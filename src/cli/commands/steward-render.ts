import type { ScanReport, StewardReport } from "../../contexts/delivery";

export function renderReport(r: StewardReport): string {
  const c = r.checks;
  const lines = [
    `PR #${r.pr} (${r.state}) at ${r.headSha.slice(0, 12)}`,
    `checks: ${c.passed} passed, ${c.failed} failed, ${c.pending} running (${c.total} total)`,
    ...r.failures.map((f) => `  ✗ ${f.name} [${f.kind}]`),
    `review comments to act on: ${r.comments.length}`,
    ...r.comments.map((m) => {
      const where = m.path ? ` ${m.path}` : "";
      return `  • ${m.id} ${m.author}${where} (${m.intent})`;
    }),
    `next: ${r.decision.action} — ${r.decision.reason}`,
  ];
  return lines.join("\n");
}

function headFor(r: ScanReport) {
  if (r.verdict === "block") return "✗ scan: blocked";
  if (r.verdict === "fix") return "⚠ scan: needs a fix";
  return "✓ scan: notes only";
}

export function renderScan(r: ScanReport): string {
  if (r.findings.length === 0) return "✓ scan: nothing found in the added lines";
  const head = headFor(r);
  return [
    head,
    ...r.findings.map((f) => `  ${f.severity} ${f.path}:${f.line} ${f.rule} — ${f.message}`),
  ].join("\n");
}
