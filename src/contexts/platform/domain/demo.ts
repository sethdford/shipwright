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
  "shipwright demo — Zero-setup live checks of Shipwright itself (no API key)",
  "",
  "USAGE",
  "  shipwright demo [--json] [--help]",
  "",
  "STAGES EXECUTED LIVE",
  "  1. Z3 Formal Prover         Prove 6/6 built-in safety theorems (incl. PCC-001)",
  "  2. PatchGuard 10-CVE        Catch & block a synthetic CVE-2007-4559 path traversal",
  "  3. A2A v1.0 & Native MCP    Verify the Agent Card & the MCP 2025-03-26 tools",
  "  4. v8 Selective Verifier    Micro-branch <5% high-leverage step (~1.08x vs 4.19x BoN)",
  "  5. v8 Socratic + Seal       Compile trace rules & check that a changed receipt is refused",
  "  6. v9 Anti-Inflation Graph  SHA-256 code-invalidate stale rules & demote inflated lessons",
  "  7. v9 AlphaEvolve Eq        Hard-veto fast buggy rewrite & promote Pareto-equivalent win",
  "  8. v14 Rust CIC Kernel      Recheck dependent-type proofs in Rust (needs Rust)",
  "  9. v14 Lean 4 Kernel        Check the Lean 4 theorems (needs Lean 4)",
  " 10. v14 Bit-Vector Proofs    Prove 32- and 64-bit overflow safety & recheck the certificate",
  " 11. v14 ELF64 Verifier       Audit compiled binaries (needs Rust)",
  " 12. v14 Native Rust Core     Cross-check the core rules in Rust (needs Rust, Linux)",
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
    "  Shipwright — Live Zero-Setup Post-Frontier Proof Demo",
    "  ══════════════════════════════════════════════════════════",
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
