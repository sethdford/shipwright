import type { SpecVerificationReport } from "./spec-verify";

function iconFor(report: SpecVerificationReport) {
  if (report.verdict === "ready") return "✓";
  if (report.verdict === "needs_clarification") return "⚠";
  return "✗";
}

export function renderSpecReport(report: SpecVerificationReport): string {
  const icon = iconFor(report);
  const lines = [
    "",
    "━━━ Shipwright Pre-Code Spec Verifier ━━━",
    `  Verdict:     ${icon} ${report.verdict.toUpperCase()} (readiness ${report.readinessScore}/100, threshold ${report.minScore})`,
    `  Metrics:     ${report.metrics.wordCount} words · ${report.metrics.criteriaCount} criteria · ${report.metrics.contradictions} contradictions · ${report.metrics.ambiguities} ambiguities`,
  ];
  if (report.findings.length > 0) {
    lines.push("", "  FINDINGS:");
    for (const f of report.findings) {
      const sym = f.severity === "error" ? "✗" : "⚠";
      lines.push(`    ${sym} [${f.kind}] ${f.message}`);
    }
  }
  if (report.clarifyingQuestions.length > 0) {
    lines.push("", "  CLARIFYING QUESTIONS (ask before coding):");
    for (const q of report.clarifyingQuestions) lines.push(`    ? ${q}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderSpecCheckHelp(): string {
  return [
    "shipwright spec-check — Pre-code specification & contradiction verifier",
    "",
    "USAGE",
    "  shipwright spec-check [--file PATH | --text TEXT] [--min-score N] [--strict] [--json]",
    "",
  ].join("\n");
}
