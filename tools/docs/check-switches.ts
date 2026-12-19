import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

/** Canonical bash pipeline/gate modules whose public switches must be documented (#8823). */
export const CHECKED_SWITCH_FILES = [
  "scripts/lib/verifier-gate.sh",
  "scripts/lib/proof-gate.sh",
  "scripts/lib/pr-steward.sh",
  "scripts/lib/pr-steward-stage.sh",
  "scripts/lib/test-sandbox.sh",
  "scripts/lib/env-cache.sh",
  "scripts/lib/patch-handoff.sh",
  "scripts/lib/pipeline-router.sh",
  "scripts/lib/governance-brief.sh",
  "scripts/lib/repo-model.sh",
  "scripts/lib/acceptance-tests.sh",
  "scripts/lib/pipeline-stages.sh",
] as const;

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

if (import.meta.main) {
  const missing = findUndocumentedSwitches();
  if (missing.length > 0) {
    for (const m of missing) console.error(`DOCS_SWITCH ${m}`);
    process.exit(1);
  }
  console.log(
    `docs:switches ok — all public switches across ${CHECKED_SWITCH_FILES.length} modules documented`,
  );
}
