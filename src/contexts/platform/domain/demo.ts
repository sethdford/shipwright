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
  "  3. RefineAct Action Guard   Block destructive delete of .github/workflows/ci.yml",
  "  4. BFT-SpecGuard Arbiter    Deterministic Z3 failure vetoes 5/5 LLM approvals",
  "  5. Dim-Factory Escalation   Verify zero-touch auto-merge risk scoring",
  "  6. A2A v1.0 & Native MCP    Verify signed Agent Card + MCP 2025-03-26 tools",
  "  7. v7 Spec Z3 Compiler      Prove Z3 unsat-core catches contradictory requirements",
  "  8. v7 SatisFix Gate         Verify 100% REQ-NNN requirement-to-proof traceability",
  "  9. v7 <250-LOC PCC Kernel   Authorize ALLOW_ZERO_HUMAN_MERGE across all 8 proof gates",
  " 10. v7 Progressive Canary    Advance healthy 1%->10% & rollback breach to @smt-invariant",
  " 11. v8 Spec Faithfulness     Verify 4-bucket executable spec faithfulness probes",
  " 12. v8 PASAC Boundary Stack  Verify 5-layer BAS containment & deny unauthorized publish",
  " 13. v8 Selective Verifier    Micro-branch <5% high-leverage step (~1.08x vs 4.19x BoN)",
  " 14. v8 SGVR & Clarity Gate   Halt vague issue with questions & compile plan milestones",
  " 15. v8 Release Campaign      Plan disjoint-path multi-PR waves & verify ABI contracts",
  " 16. v8 Socratic + Seal       Compile trace rules & check that a changed receipt is refused",
  " 17. v9 SWE-Fuzz              Catch & delta-minimize adversarial crash input",
  " 18. v9 HarnessTax Pruner     Profile token/retry bloat & emit ranked prune plan",
  " 19. v9 Anti-Inflation Graph  SHA-256 code-invalidate stale rules & demote inflated lessons",
  " 20. v9 Z3 Guard Synthesizer  Synthesize TS guard & prove bypass-free via live Z3 (unsat)",
  " 21. v9 Blame & ToM-SWE       Pinpoint root-cause span & score silent maintainer taste",
  " 22. v9 AlphaEvolve Eq        Hard-veto fast buggy rewrite & promote Pareto-equivalent win",
  " 23. v14 Rust CIC Kernel      Recheck dependent-type proofs in Rust (needs Rust)",
  " 24. v14 Lean 4 Kernel        Check the Lean 4 theorems (needs Lean 4)",
  " 25. v14 Bit-Vector Proofs    Prove 32- and 64-bit overflow safety & recheck the certificate",
  " 26. v14 ELF64 Verifier       Audit compiled binaries (needs Rust)",
  " 27. v14 seccomp Sandbox      Prove & try the system-call filter (needs Rust, Linux)",
  " 28. v14 Native Rust Core     Cross-check the core rules in Rust (needs Rust, Linux)",
  " 29. v16 Ops                  Prove a safe fix & refuse one that breaches its limits",
  " 30. v16 Data                 Catch personal data that leaks through a pipeline",
  " 31. v16 IaC                  Refuse a hostile Terraform plan & right-size the cloud bill",
  " 32. v16 Supply Chain         Audit, sandbox & attest a release (needs Rust)",
  " 33. v16 Migrations           Catch an unsafe migration & try both versions on SQLite",
  " 34. v16 Compliance           Check an ML release gate, a ledger & an evidence bundle",
  " 35. v17 Protocol             Find a split brain within k steps & prove the lease rule",
  " 36. v17 Selective Disclosure Disclose some audit facts & keep the rest hidden",
  " 37. v17 Runtime Guard        Catch a changed binary & prove the rollback (needs Rust)",
  " 38. v17 API Contracts        Catch a breaking API or Protobuf change",
  " 39. v17 Proof Mesh           Verify proofs across repositories & refuse a changed handoff",
  " 40. v18 k-Induction & ZK     Prove the lease rule for any run length & a sum in zero knowledge (needs Rust)",
  " 41. v18 Transparency Log     Check log inclusion & refuse a rewritten history",
  " 42. v18 Compose & Chaos      Catch a retry storm & shrink a failing fault trace",
  " 43. v18 Autopilot            Run migration, guard & rollback as one loop (needs Rust)",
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
