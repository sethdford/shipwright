/**
 * Pure domain types, CLI option parsing, and rendering for `shipwright demo` (F1 — zero I/O).
 */

export interface DemoOptions {
  readonly json: boolean;
  readonly help: boolean;
}

export interface DemoStageResult {
  readonly id: string;
  readonly title: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly detail: string;
}

export interface DemoReport {
  readonly schema: 1;
  readonly passed: boolean;
  readonly passedCount: number;
  readonly totalCount: number;
  readonly totalDurationMs: number;
  readonly stages: readonly DemoStageResult[];
}

export const DEMO_HELP_TEXT = [
  "shipwright demo — Zero-setup live E2E proof of Shipwright v6.0 (no API key required)",
  "",
  "USAGE",
  "  shipwright demo [--json] [--help]",
  "",
  "STAGES EXECUTED LIVE",
  "  1. Z3 Formal Prover         Prove 5/5 built-in concurrency & safety theorems",
  "  2. PatchGuard 10-CVE        Catch & block a synthetic CVE-2007-4559 path traversal",
  "  3. RefineAct Action Guard   Block destructive delete of .github/workflows/ci.yml",
  "  4. BFT-SpecGuard Arbiter    Deterministic Z3 failure vetoes 5/5 LLM approvals",
  "  5. Dim-Factory Escalation   Verify zero-touch auto-merge risk scoring",
  "  6. A2A v1.0 & Native MCP    Verify signed Agent Card + MCP 2025-03-26 tools",
].join("\n");

export function parseDemoArgs(args: readonly string[]): DemoOptions {
  return {
    json: args.includes("--json"),
    help: args.includes("--help") || args.includes("-h") || args[0] === "help",
  };
}

export function buildDemoReport(stages: readonly DemoStageResult[]): DemoReport {
  const passedCount = stages.filter((s) => s.passed).length;
  const totalDurationMs = stages.reduce((sum, s) => sum + s.durationMs, 0);
  return {
    schema: 1,
    passed: passedCount === stages.length && stages.length > 0,
    passedCount,
    totalCount: stages.length,
    totalDurationMs,
    stages,
  };
}

export function renderDemoReport(report: DemoReport): string {
  const lines: string[] = [
    "",
    "  Shipwright v6.0 — Live Zero-Setup Self-Verification Demo",
    "  ════════════════════════════════════════════════════════",
  ];
  for (const s of report.stages) {
    const icon = s.passed ? "✓" : "✗";
    lines.push(`  ${icon} [${s.id}] ${s.title} (${s.durationMs}ms)`);
    lines.push(`      ${s.detail}`);
  }
  lines.push("  ────────────────────────────────────────────────────────");
  const verdict = report.passed ? "ALL PROOFS VERIFIED" : "VERIFICATION FAILED";
  lines.push(
    `  Result: ${verdict} (${report.passedCount}/${report.totalCount} stages, ${report.totalDurationMs}ms)`,
  );
  lines.push("");
  return lines.join("\n");
}
