import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ClassDeclaration,
  type ClassMember,
  type Constructor,
  type Expression,
  type Module,
  type ModuleItem,
  parseSync,
  type TsInterfaceDeclaration,
  type TsMethodSignature,
  type TsType,
  type TsTypeElement,
} from "@swc/core";
import { ROOT, trackedFiles } from "./rule-catalog";

/**
 * F10 FenceToken + IdempotencyKey enforcement checker.
 *
 * Verifies four invariants across `src/`:
 * 1. Every GitHub/integration writer port interface (`*Writer` in `src/contexts/integrations/**`,
 *    `*GithubWriter` / `StewardWriter` anywhere in `src/contexts/**`) requires
 *    `(fence: FenceToken, key: IdempotencyKey, ...)` on every method.
 * 2. Every concrete GitHub writer adapter class in `src/adapters/github/**` implementing a `*Writer`
 *    port requires a non-optional `SideEffects` parameter in its constructor and routes every public
 *    method through a fenced helper (`runFencedWrite`, `fencedOutcome`, `fencedGh`).
 * 3. Every run-scoped write method on the durability ports (`src/shared/kernel/durability.ts`)
 *    requires a non-optional `FenceToken` (and `IdempotencyKey` for `SideEffects`).
 * 4. `git push` and direct `api.github.com` `fetch` writes stay confined to their audited adapters.
 */

const FENCED_HELPERS = new Set([
  "runFencedWrite",
  "fencedOutcome",
  "fencedIncident",
  "fencedPr",
  "fencedStdout",
  "fencedGh",
]);
const GIT_PUSH_ALLOWLIST = new Set([
  "src/adapters/github/gh-writer-git.ts",
  "src/adapters/github/git-proof-branch.ts",
]);
const GITHUB_FETCH_ALLOWLIST = new Set(["src/adapters/github/github-app-token.ts"]);
const DURABILITY_FENCED: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  WorkQueue: { heartbeat: ["FenceToken"], complete: ["FenceToken"] },
  RunJournal: { append: ["FenceToken"] },
  SideEffects: {
    begin: ["FenceToken", "IdempotencyKey"],
    finish: ["FenceToken", "IdempotencyKey"],
  },
};

function parseTs(file: string, source: string): Module {
  return parseSync(source, { syntax: "typescript", tsx: file.endsWith(".tsx") });
}

function typeName(t: TsType | undefined): string | null {
  if (!t) return null;
  if (t.type === "TsTypeReference" && t.typeName.type === "Identifier") return t.typeName.value;
  return null;
}

function isOptionalParam(p: {
  optional?: boolean;
  typeAnnotation?: { typeAnnotation?: TsType };
}): boolean {
  if (p.optional) return true;
  const ann = p.typeAnnotation?.typeAnnotation;
  if (!ann || ann.type !== "TsUnionType") return false;
  return ann.types.some((t) => t.type === "TsKeywordType" && t.kind === "undefined");
}

function paramTypeName(p: unknown): { name: string | null; optional: boolean } {
  if (!p || typeof p !== "object") return { name: null, optional: true };
  const node = p as {
    type?: string;
    pat?: { optional?: boolean; typeAnnotation?: { typeAnnotation?: TsType } };
    param?: { optional?: boolean; typeAnnotation?: { typeAnnotation?: TsType } };
    optional?: boolean;
    typeAnnotation?: { typeAnnotation?: TsType };
  };
  const target =
    node.type === "Parameter" ? node.pat : node.type === "TsParameterProperty" ? node.param : node;
  if (!target) return { name: null, optional: true };
  return {
    name: typeName(target.typeAnnotation?.typeAnnotation),
    optional: isOptionalParam(target),
  };
}

function keyName(key: { type: string; value?: string }): string {
  return key.type === "Identifier" ? (key.value ?? "") : "";
}

function isWriterInterface(file: string, name: string): boolean {
  if (file.startsWith("src/contexts/integrations/") && name.endsWith("Writer")) return true;
  return (
    file.startsWith("src/contexts/") && (name.endsWith("GithubWriter") || name === "StewardWriter")
  );
}

function checkParamPrefix(
  file: string,
  owner: string,
  method: string,
  params: readonly unknown[],
  expected: readonly string[],
): string[] {
  const out: string[] = [];
  for (let i = 0; i < expected.length; i++) {
    const got = paramTypeName(params[i]);
    if (got.optional || got.name !== expected[i]) {
      out.push(
        `F10-FENCE ${file} — ${owner}.${method} parameter ${i + 1} must be a non-optional ${expected[i]} (got ${got.optional ? "optional " : ""}${got.name ?? "missing"}).`,
      );
    }
  }
  return out;
}

function checkInterfaceMethods(
  file: string,
  iface: TsInterfaceDeclaration,
  expectedFor: (method: string) => readonly string[] | undefined,
): string[] {
  const out: string[] = [];
  for (const member of iface.body.body as readonly TsTypeElement[]) {
    if (member.type !== "TsMethodSignature") continue;
    const m = member as TsMethodSignature;
    const name = keyName(m.key as { type: string; value?: string });
    const req = expectedFor(name);
    if (req) out.push(...checkParamPrefix(file, iface.id.value, name, m.params, req));
  }
  return out;
}

function callsFencedHelper(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(callsFencedHelper);
  const rec = node as Record<string, unknown>;
  if (rec.type === "CallExpression") {
    const callee = rec.callee as Expression | undefined;
    if (callee?.type === "Identifier" && FENCED_HELPERS.has(callee.value)) return true;
    if (
      callee?.type === "MemberExpression" &&
      callee.property.type === "Identifier" &&
      FENCED_HELPERS.has(callee.property.value)
    ) {
      return true;
    }
  }
  return Object.values(rec).some(callsFencedHelper);
}

function checkWriterClass(file: string, cls: ClassDeclaration): string[] {
  const impls = cls.implements.map((i) =>
    i.expression.type === "Identifier" ? i.expression.value : "",
  );
  if (!impls.some((name) => name.endsWith("Writer"))) return [];
  const out: string[] = [];
  const cname = cls.identifier.value;
  const ctor = cls.body.find((m): m is Constructor => m.type === "Constructor");
  const hasSideEffects = (ctor?.params ?? []).some((p) => {
    const info = paramTypeName(p);
    return !info.optional && info.name === "SideEffects";
  });
  if (!hasSideEffects) {
    out.push(
      `F10-FENCE ${file} — ${cname} constructor must require a non-optional SideEffects parameter.`,
    );
  }
  for (const m of cls.body as readonly ClassMember[]) {
    if (
      m.type !== "ClassMethod" ||
      m.accessibility === "private" ||
      m.accessibility === "protected"
    )
      continue;
    const mname = keyName(m.key as { type: string; value?: string });
    out.push(
      ...checkParamPrefix(file, cname, mname, m.function.params, ["FenceToken", "IdempotencyKey"]),
    );
    if (!callsFencedHelper(m.function.body)) {
      out.push(
        `F10-FENCE ${file} — ${cname}.${mname} must execute through runFencedWrite/fencedOutcome/fencedGh.`,
      );
    }
  }
  return out;
}

function stringLiteral(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  const n = node as { type?: string; value?: string; quasis?: { raw?: string }[] };
  if (n.type === "StringLiteral") return n.value ?? null;
  if (n.type === "TemplateLiteral" && (n.quasis?.length ?? 0) === 1)
    return n.quasis?.[0]?.raw ?? null;
  return null;
}

function scanArrayAndFetch(file: string, node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) scanArrayAndFetch(file, item, out);
    return;
  }
  const rec = node as Record<string, unknown>;
  if (rec.type === "ArrayExpression" && !GIT_PUSH_ALLOWLIST.has(file)) {
    const elems = (rec.elements as ({ expression?: unknown } | null)[] | undefined) ?? [];
    const literals = elems
      .map((e) => stringLiteral(e?.expression))
      .filter((s): s is string => s !== null);
    if (literals[0] === "git" && literals.includes("push")) {
      out.push(
        `F10-FENCE ${file} — git push is only allowed in audited fenced writers (${[...GIT_PUSH_ALLOWLIST].join(", ")}).`,
      );
    }
  }
  if (rec.type === "CallExpression" && !GITHUB_FETCH_ALLOWLIST.has(file)) {
    const callee = rec.callee as { type?: string; value?: string } | undefined;
    if (callee?.type === "Identifier" && callee.value === "fetch") {
      const args = (rec.arguments as { expression?: unknown }[] | undefined) ?? [];
      const first = JSON.stringify(args[0]?.expression ?? "");
      const opts = JSON.stringify(args[1]?.expression ?? "");
      if (first.includes("api.github.com") && /\b(POST|PATCH|PUT|DELETE)\b/i.test(opts)) {
        out.push(
          `F10-FENCE ${file} — direct api.github.com fetch write must go through a fenced GithubWriter adapter.`,
        );
      }
    }
  }
  for (const val of Object.values(rec)) scanArrayAndFetch(file, val, out);
}

function unwrapItem(item: ModuleItem): ModuleItem {
  if (item.type === "ExportDeclaration") return item.declaration as unknown as ModuleItem;
  return item;
}

/** Check one TypeScript file for F10 fencing & write-boundary violations. */
export function checkF10Source(file: string, source: string): string[] {
  const ast = parseTs(file, source);
  const out: string[] = [];
  for (const raw of ast.body) {
    const item = unwrapItem(raw);
    if (item.type === "TsInterfaceDeclaration") {
      if (file === "src/shared/kernel/durability.ts" && item.id.value in DURABILITY_FENCED) {
        const spec = DURABILITY_FENCED[item.id.value];
        out.push(...checkInterfaceMethods(file, item, (m) => spec?.[m]));
      } else if (isWriterInterface(file, item.id.value)) {
        out.push(...checkInterfaceMethods(file, item, () => ["FenceToken", "IdempotencyKey"]));
      }
    } else if (item.type === "ClassDeclaration" && file.startsWith("src/adapters/github/")) {
      out.push(...checkWriterClass(file, item));
    }
  }
  if (file.startsWith("src/") && !file.endsWith(".test.ts") && !file.startsWith("src/testing/")) {
    scanArrayAndFetch(file, ast, out);
  }
  return out;
}

export async function scan(root = ROOT): Promise<string[]> {
  const files = (await trackedFiles(root)).filter(
    (f) => f.startsWith("src/") && /\.(ts|tsx|mts|cts)$/.test(f) && !f.endsWith(".test.ts"),
  );
  return files.flatMap((f) => checkF10Source(f, readFileSync(join(root, f), "utf8")));
}

if (import.meta.main) {
  const found = await scan();
  for (const f of found) console.error(f);
  process.exit(found.length ? 1 : 0);
}
