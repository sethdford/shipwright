import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

/** Bash modules whose public switches must be documented (#8823). */
export const CHECKED_SWITCH_FILES = [
  "scripts/lib/test-sandbox.sh",
  "scripts/lib/env-cache.sh",
  "scripts/lib/patch-handoff.sh",
  "scripts/lib/acceptance-tests.sh",
] as const;

/** The pages that tell people which switches exist. */
const SWITCH_PAGES = [
  "docs/reference/switches.md",
  "website/src/content/docs/reference/configuration.mdx",
] as const;
const OURS = /^(?:SHIPWRIGHT|SW|HANDOFF|PIPELINE|DASHBOARD)_[A-Z0-9_]+$/;
/** Where a switch can be read. Tests, and lists of names to unset, are not readers. */
const READERS = ["src", "scripts", "dashboard", "tools", ".github", ".claude/hooks"];
const NOT_A_READER =
  /-test\.sh$|\.test\.ts$|^src\/testing\/|^tools\/docs\/|baseline|\.md$|^scripts\/lib\/(?:test-gate-env\.sh|test-isolate\.sh|test-helpers\.sh|pipeline-features\.json)$/;
const COMMENT = /^\s*(?:#|\/\/|\*|\/\*)/;

const SWITCH_RE = /\$\{((?:SHIPWRIGHT|SW|HANDOFF)_[A-Z0-9_]+)(?::[-+?]|[^A-Z0-9_])/g;
const INTERNAL_SUFFIXES = [
  "_DIR",
  "_LOADED",
  "_DEFAULT",
  "_EMPTY_TREE",
  "_EXCLUDE_PATHSPEC",
  "_TS_CLI",
];

function isPublicSwitch(name: string): boolean {
  if (name.startsWith("SW_TG_")) return name === "SW_TG_LOCKED_TESTS";
  return !INTERNAL_SUFFIXES.some((s) => name.endsWith(s));
}

export function extractPublicSwitches(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(SWITCH_RE)) {
    const name = m[1];
    if (name && isPublicSwitch(name)) found.add(name);
  }
  return [...found].sort();
}

export function extractDocumentedSwitches(markdown: string): Set<string> {
  const documented = new Set<string>();
  for (const m of markdown.matchAll(/`([A-Z][A-Z0-9_]+)`/g)) {
    if (m[1]) documented.add(m[1]);
  }
  return documented;
}

export function findUndocumentedSwitches(root: string = ROOT): string[] {
  const switchesDoc = readFileSync(join(root, "docs/reference/switches.md"), "utf8");
  const documented = extractDocumentedSwitches(switchesDoc);
  const missing: string[] = [];

  for (const rel of CHECKED_SWITCH_FILES) {
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    const vars = extractPublicSwitches(readFileSync(abs, "utf8"));
    for (const v of vars) {
      if (!documented.has(v))
        missing.push(`${rel}: ${v} is missing from docs/reference/switches.md`);
    }
  }
  return missing;
}

/** The switches that a page's tables describe, from the first cell of each row. */
export function tabledSwitches(markdown: string): string[] {
  const cells = [...markdown.matchAll(/^\|([^|]+)\|/gm)].map((m) => m[1] ?? "");
  const names = cells.flatMap((cell) => [...cell.matchAll(/`([A-Z][A-Z0-9_]+)`/g)]);
  return [...new Set(names.map((m) => m[1] ?? ""))].filter((n) => OURS.test(n));
}

function codeWords(root: string): ReadonlySet<string> {
  const listed = Bun.spawnSync(["git", "ls-files", ...READERS], { cwd: root }).stdout.toString();
  const words = new Set<string>();
  for (const file of listed.split("\n")) {
    if (!/\.(?:ts|sh|mjs|ya?ml)$/.test(file) || NOT_A_READER.test(file)) continue;
    if (!existsSync(join(root, file))) continue;
    for (const line of readFileSync(join(root, file), "utf8").split("\n")) {
      if (COMMENT.test(line)) continue;
      for (const m of line.matchAll(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g)) words.add(m[0]);
    }
  }
  return words;
}

/** Documented switches that no code reads: setting them does nothing (ADR-0068). */
export function findDeadSwitches(root: string = ROOT): string[] {
  const words = codeWords(root);
  return SWITCH_PAGES.flatMap((page) =>
    tabledSwitches(readFileSync(join(root, page), "utf8"))
      .filter((name) => !words.has(name))
      .map((name) => `${page}: nothing reads ${name}; remove its row, or connect it (ADR-0068)`),
  );
}

if (import.meta.main) {
  const problems = [...findUndocumentedSwitches(), ...findDeadSwitches()];
  if (problems.length > 0) {
    for (const p of problems) console.error(`DOCS_SWITCH ${p}`);
    process.exit(1);
  }
  console.log(
    "docs:switches ok — every public switch is documented, and every documented one is read",
  );
}
