/**
 * Repository organization & hygiene domain (`shipwright hygiene`).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */

export interface HygieneScanCounts {
  readonly scripts: number;
  readonly tests: number;
  readonly namingIssues: number;
  readonly deadCandidates: number;
  readonly dependencies: number;
  readonly hardcodedFallbacks: number;
}

export interface HygieneReportPayload {
  readonly timestamp: string;
  readonly repoRoot: string;
  readonly sections: {
    readonly structure: { readonly scripts: number; readonly tests: number; readonly ok: boolean };
    readonly naming: { readonly issues: number; readonly ok: boolean };
    readonly dead_code: { readonly candidates: number };
    readonly dependencies: { readonly count: number };
  };
}

export interface PlatformHygienePayload {
  readonly timestamp: string;
  readonly counts: {
    readonly hardcoded_fallbacks: number;
    readonly scripts_scanned: number;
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
    "  structure           Validate repository directory layout",
    "  naming              Check script and module naming conventions",
    "  dead-code           Scan for unreferenced helper functions",
    "  dependencies        Audit package.json dependencies",
    "  platform-refactor   Scan scripts for hardcoded fallbacks (.claude/platform-hygiene.json)",
    "  help                Show this help message",
  ].join("\n");
}

export function buildHygieneReport(
  repoRoot: string,
  counts: HygieneScanCounts,
  nowIso: string,
): HygieneReportPayload {
  return {
    timestamp: nowIso,
    repoRoot,
    sections: {
      structure: { scripts: counts.scripts, tests: counts.tests, ok: counts.scripts >= 0 },
      naming: { issues: counts.namingIssues, ok: counts.namingIssues === 0 },
      dead_code: { candidates: counts.deadCandidates },
      dependencies: { count: counts.dependencies },
    },
  };
}

export function buildPlatformHygieneReport(
  counts: HygieneScanCounts,
  nowIso: string,
): PlatformHygienePayload {
  return {
    timestamp: nowIso,
    counts: {
      hardcoded_fallbacks: counts.hardcodedFallbacks,
      scripts_scanned: counts.scripts,
    },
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
