import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const AST_GREP = join(ROOT, "node_modules/.bin/ast-grep");
const NO_IGNORE = ["hidden", "dot", "exclude", "global", "parent", "vcs"].flatMap((k) => [
  "--no-ignore",
  k,
]);

export interface MeasuredFunction {
  readonly id: string;
  readonly lines: number;
}

interface ByteRange {
  readonly start: number;
  readonly end: number;
}
interface SgCapture {
  readonly text: string;
  readonly range: { readonly byteOffset: ByteRange };
}
export interface SgMatch {
  readonly ruleId: string;
  readonly file: string;
  readonly text: string;
  readonly range: {
    readonly byteOffset: ByteRange;
    readonly start: { readonly line: number };
    readonly end: { readonly line: number };
  };
  readonly metaVariables?: {
    readonly single?: Record<string, SgCapture>;
    readonly multi?: Record<string, readonly SgCapture[]>;
  };
}

interface MatchIndex {
  ownName: Map<string, { text: string; start: number }>;
  bindings: Map<string, string>;
  callArgs: Map<string, string>;
  methods: Set<string>;
  exportStart: Map<string, number>;
}

const FN_KINDS = [
  "function_declaration",
  "generator_function_declaration",
  "function_expression",
  "generator_function",
  "arrow_function",
  "method_definition",
];
const NAMED_KINDS = [
  "function_declaration",
  "generator_function_declaration",
  "function_expression",
  "generator_function",
  "method_definition",
  "class_declaration",
  "abstract_class_declaration",
  "class",
];

function inlineRules(language: "TypeScript" | "Tsx"): string {
  const withBody = FN_KINDS.map(
    (k) => `    - kind: ${k}\n      has: { field: body, pattern: $BODY }`,
  ).join("\n");
  const withName = NAMED_KINDS.map(
    (k) => `    - kind: ${k}\n      has: { field: name, pattern: $NAME }`,
  ).join("\n");
  return [
    `id: fn\nlanguage: ${language}\nrule:\n  any:\n${withBody}`,
    `id: named\nlanguage: ${language}\nrule:\n  any:\n${withName}`,
    `id: method\nlanguage: ${language}\nrule:\n  kind: method_definition\n  has: { field: body, pattern: $BODY }`,
    `id: class-like\nlanguage: ${language}\nrule:\n  any:\n    - kind: class_declaration\n    - kind: abstract_class_declaration\n    - kind: class`,
    `id: object-lit\nlanguage: ${language}\nrule:\n  kind: object`,
    `id: binding\nlanguage: ${language}\nrule:\n  any:\n    - kind: variable_declarator\n      all:\n        - has: { field: name, pattern: $NAME }\n        - has: { field: value, pattern: $VAL }\n    - kind: pair\n      all:\n        - has: { field: key, pattern: $NAME }\n        - has: { field: value, pattern: $VAL }`,
    `id: call\nlanguage: ${language}\nrule:\n  any:\n    - kind: call_expression\n      all:\n        - has: { field: function, pattern: $CALLEE }\n        - has: { field: arguments, pattern: { context: "f($$$ARGS)", selector: arguments } }\n    - kind: new_expression\n      all:\n        - has: { field: constructor, pattern: $CALLEE }\n        - has: { field: arguments, pattern: { context: "f($$$ARGS)", selector: arguments } }`,
    `id: export-fn\nlanguage: ${language}\nrule:\n  kind: export_statement\n  has:\n    any:\n      - kind: function_declaration\n      - kind: generator_function_declaration\n      - kind: function_expression\n      - kind: generator_function\n    pattern: $FN\n    stopBy: neighbor`,
  ].join("\n---\n");
}

const spanKey = (r: ByteRange) => `${r.start}:${r.end}`;

function propName(raw: string): string | undefined {
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1);
  }
  if (raw.startsWith("[") && raw.endsWith("]")) return `[${raw.slice(1, -1).trim()}]`;
  if (/^[#$_\p{ID_Start}](?:[$\p{ID_Continue}]|\u200C|\u200D)*$/u.test(raw) || /^\d/.test(raw)) {
    return raw;
  }
  return undefined;
}

function calleeName(raw: string): string {
  const s = raw.trim();
  if (/^[$\p{ID_Start}](?:[$\p{ID_Continue}]|\u200C|\u200D)*$/u.test(s)) return s;
  const prop = /(?:\.|\?\.)\s*([#$_\p{ID_Start}](?:[$\p{ID_Continue}]|\u200C|\u200D)*)$/u.exec(s);
  return prop?.[1] ?? "call";
}

function runScan(args: readonly string[], stdin?: string): SgMatch[] {
  const proc = Bun.spawnSync([AST_GREP, "scan", ...args, "--json=stream", "--color=never"], {
    cwd: ROOT,
    stdin: stdin === undefined ? undefined : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`ast-grep scan failed (exit ${proc.exitCode}):\n${proc.stderr.toString()}`);
  }
  const out: SgMatch[] = [];
  for (const line of proc.stdout.toString().split("\n")) {
    if (line.trim()) out.push(JSON.parse(line) as SgMatch);
  }
  return out;
}

export function scanSource(file: string, text: string): SgMatch[] {
  const lang = file.endsWith(".tsx") ? "Tsx" : "TypeScript";
  return runScan(["--inline-rules", inlineRules(lang), "--stdin"], text);
}

export function scanFiles(files: readonly string[]): Map<string, SgMatch[]> {
  const byFile = new Map<string, SgMatch[]>();
  const groups = [
    ["TypeScript", files.filter((f) => !f.endsWith(".tsx"))],
    ["Tsx", files.filter((f) => f.endsWith(".tsx"))],
  ] as const;
  for (const [lang, group] of groups) {
    if (group.length === 0) continue;
    for (const m of runScan(["--inline-rules", inlineRules(lang), ...NO_IGNORE, ...group])) {
      const list = byFile.get(m.file) ?? [];
      list.push(m);
      byFile.set(m.file, list);
    }
  }
  return byFile;
}

function indexMatches(matches: readonly SgMatch[]): MatchIndex {
  const ownName = new Map<string, { text: string; start: number }>();
  const bindings = new Map<string, string>();
  const callArgs = new Map<string, string>();
  const methods = new Set<string>();
  const exportStart = new Map<string, number>();

  for (const m of matches) {
    const single = m.metaVariables?.single;
    if (m.ruleId === "named" && single?.NAME) {
      ownName.set(spanKey(m.range.byteOffset), {
        text: single.NAME.text,
        start: single.NAME.range.byteOffset.start,
      });
    } else if (m.ruleId === "method") {
      methods.add(spanKey(m.range.byteOffset));
    } else if (m.ruleId === "binding" && single?.NAME && single?.VAL) {
      const name = propName(single.NAME.text);
      if (name !== undefined) bindings.set(spanKey(single.VAL.range.byteOffset), name);
    } else if (m.ruleId === "call" && single?.CALLEE) {
      const callee = calleeName(single.CALLEE.text);
      const args = (m.metaVariables?.multi?.ARGS ?? []).filter(
        (a) => a.text !== "," && !a.text.startsWith("//") && !a.text.startsWith("/*"),
      );
      for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg) callArgs.set(spanKey(arg.range.byteOffset), `<${callee}-arg${i}>`);
      }
    } else if (m.ruleId === "export-fn" && single?.FN) {
      exportStart.set(spanKey(single.FN.range.byteOffset), m.range.start.line);
    }
  }
  return { ownName, bindings, callArgs, methods, exportStart };
}

function fnName(k: string, m: SgMatch, idx: MatchIndex): string {
  const own = idx.ownName.get(k);
  const pn = own ? propName(own.text) : undefined;
  if (own && pn !== undefined) {
    if (!idx.methods.has(k)) return pn;
    if (pn === "constructor") return "constructor";
    const prefix = Buffer.from(m.text, "utf8")
      .subarray(0, own.start - m.range.byteOffset.start)
      .toString("utf8");
    if (/(?:^|[^\w$@.])get\s*$/.test(prefix)) return `get:${pn}`;
    if (/(?:^|[^\w$@.])set\s*$/.test(prefix)) return `set:${pn}`;
    return pn;
  }
  return idx.bindings.get(k) ?? idx.callArgs.get(k) ?? "anon";
}

function scopeNodes(matches: readonly SgMatch[], bindings: ReadonlyMap<string, string>) {
  const nodes: { kind: "fn" | "class" | "object"; start: number; end: number; m: SgMatch }[] = [];
  for (const m of matches) {
    const { start, end } = m.range.byteOffset;
    if (m.ruleId === "fn") nodes.push({ kind: "fn", start, end, m });
    else if (m.ruleId === "class-like") nodes.push({ kind: "class", start, end, m });
    else if (m.ruleId === "object-lit" && bindings.has(spanKey(m.range.byteOffset))) {
      nodes.push({ kind: "object", start, end, m });
    }
  }
  return nodes.sort((a, b) => a.start - b.start || b.end - a.end);
}

export function extractFunctions(file: string, matches: readonly SgMatch[]): MeasuredFunction[] {
  const idx = indexMatches(matches);
  const stack: { end: number; name: string }[] = [];
  const functions: MeasuredFunction[] = [];
  const seen = new Map<string, number>();

  for (const node of scopeNodes(matches, idx.bindings)) {
    while (stack.length > 0 && (stack[stack.length - 1]?.end ?? 0) <= node.start) stack.pop();
    const k = spanKey(node.m.range.byteOffset);
    if (node.kind === "fn") {
      const name = fnName(k, node.m, idx);
      const qualified = [...stack.map((s) => s.name), name].join(".");
      const n = (seen.get(qualified) ?? 0) + 1;
      seen.set(qualified, n);
      const startLine = idx.exportStart.get(k) ?? node.m.range.start.line;
      functions.push({
        id: `${file}#${qualified}${n > 1 ? `#${n}` : ""}`,
        lines: node.m.range.end.line - startLine + 1,
      });
      stack.push({ end: node.end, name });
    } else {
      const name =
        node.kind === "class"
          ? (idx.ownName.get(k)?.text ?? idx.bindings.get(k) ?? "anon")
          : idx.bindings.get(k);
      if (name !== undefined) stack.push({ end: node.end, name });
    }
  }
  return functions;
}
