/**
 * Repository organization & hygiene domain (`shipwright hygiene`).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */

import {
  missingParts,
  neverMentioned,
  oddNames,
  type RepoFile,
  surveySources,
  unusedPackages,
} from "./source-survey";

export interface HygieneFindings {
  readonly sources: number;
  readonly tests: number;
  readonly missing: readonly string[];
  readonly oddNames: readonly string[];
  readonly neverMentioned: readonly string[];
  readonly packages: { readonly declared: number; readonly unused: readonly string[] };
  readonly scripts: number;
  readonly hardcodedFallbacks: number;
}

export function inspect(files: readonly RepoFile[]): HygieneFindings {
  const { sources, tests } = surveySources(files);
  const scripts = files.filter((f) => f.path.endsWith(".sh"));
  return {
    sources: sources.length,
    tests: tests.length,
    missing: missingParts(files),
    oddNames: oddNames(files),
    neverMentioned: neverMentioned(files),
    packages: unusedPackages(files),
    scripts: scripts.length,
    hardcodedFallbacks: countHardcodedFallbacks(scripts.map((f) => f.text)),
  };
}

export function renderHygieneHelp(): string {
  return [
    "shipwright hygiene — Repository Organization, Audits & Cleanup",
    "",
    "USAGE:",
    "  shipwright hygiene <subcommand> [options]",
    "",
    "SUBCOMMANDS:",
    "  report              Generate full JSON hygiene report (.claude/hygiene-report.json)",
    "  structure           Source files, tests, and what is missing",
    "  naming              File names in another style than the rest",
    "  dead-code           Functions that nothing else mentions",
    "  dependencies        Packages in package.json that nothing mentions",
    "  platform-refactor   Scan scripts for hardcoded fallbacks (.claude/platform-hygiene.json)",
    "  help                Show this help message",
  ].join("\n");
}

export function buildHygieneReport(repoRoot: string, found: HygieneFindings, nowIso: string) {
  return {
    timestamp: nowIso,
    repoRoot,
    sections: {
      structure: {
        sources: found.sources,
        tests: found.tests,
        missing: found.missing,
        ok: found.missing.length === 0,
      },
      naming: { issues: found.oddNames, ok: found.oddNames.length === 0 },
      dead_code: { candidates: found.neverMentioned },
      dependencies: { count: found.packages.declared, unused: found.packages.unused },
    },
  };
}

export function buildPlatformHygieneReport(found: HygieneFindings, nowIso: string) {
  return {
    timestamp: nowIso,
    counts: { hardcoded_fallbacks: found.hardcodedFallbacks, scripts_scanned: found.scripts },
  };
}

export function countHardcodedFallbacks(sources: readonly string[]): number {
  let n = 0;
  for (const s of sources) {
    const matches = s.match(/localhost:\d+|127\.0\.0\.1:\d+|\|\|\s*echo\s+["']?0["']?/g);
    if (matches) n += matches.length;
  }
  return n;
}
