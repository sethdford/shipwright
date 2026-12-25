import type { BudgetTrajectory, VitalsReport, VitalsVerdict } from "./vitals";

function verdictLabel(verdict: VitalsVerdict): string {
  switch (verdict) {
    case "continue":
      return "healthy";
    case "warn":
      return "sluggish";
    case "intervene":
      return "stalling";
    case "abort":
      return "critical";
  }
}

function baseFor(momentum: number) {
  if (momentum >= 70) return "advancing";
  if (momentum >= 40) return "steady";
  return "stagnant";
}

function momentumDescription(momentum: number, stage: string): string {
  const base = baseFor(momentum);
  return stage !== "unknown" ? `${base} (${stage})` : base;
}

function convergenceDescription(convergence: number): string {
  if (convergence >= 70) return "issues decreasing";
  if (convergence >= 40) return "flat";
  return "issues increasing";
}

function labelFor(current: number, prevScore: number) {
  if (current > prevScore) return "improving";
  if (current < prevScore) return "declining";
  return "stable";
}

function trajectoryLine(prevScore: number | null, current: number): string | null {
  if (prevScore === null) return null;
  const label = labelFor(current, prevScore);
  return `  Trajectory:      ${label} (was ${prevScore} → ${current})`;
}

function budgetTrajectoryNote(budgetTrajectory: BudgetTrajectory): string[] {
  if (budgetTrajectory === "warn") {
    return ["  ⚠ Budget trajectory: may not have enough to finish", ""];
  }
  if (budgetTrajectory === "stop") {
    return ["  ✗ Budget trajectory: insufficient funds to continue", ""];
  }
  return [];
}

export function renderVitalsDashboard(
  report: VitalsReport,
  budgetTrajectory: BudgetTrajectory,
): string {
  const title = report.pipeline.issue
    ? `Pipeline Vitals — issue #${report.pipeline.issue}`
    : "Pipeline Vitals";
  const budgetDesc =
    report.budget.remaining === "unlimited"
      ? "no budget set"
      : `$${report.budget.remaining} remaining ($${report.budget.today_spent} burned)`;
  const pad = (n: number) => String(n).padStart(3, " ");
  const lines = [
    "",
    `  ${title}`,
    "  ══════════════════════════════════════════",
    "",
    `  Health Score:     ${report.health_score}/100  (${verdictLabel(report.verdict)})`,
    `    Momentum:      ${pad(report.signals.momentum)}  ${momentumDescription(report.signals.momentum, report.pipeline.stage)}`,
    `    Convergence:   ${pad(report.signals.convergence)}  ${convergenceDescription(report.signals.convergence)}`,
    `    Budget:        ${pad(report.signals.budget)}  ${budgetDesc}`,
    `    Error Maturity:${pad(report.signals.error_maturity)}  ${report.errors.unique} unique / ${report.errors.total} total`,
    "",
  ];
  const traj = trajectoryLine(report.prev_score, report.health_score);
  if (traj) lines.push(traj);
  lines.push(`  Recommendation:  ${report.recommended_action}`, "");
  const { stage, iteration, elapsed, status } = report.pipeline;
  if (stage !== "unknown") {
    const lead = status === "running" || status === "unknown" ? "Active" : `Ended (${status})`;
    lines.push(`  ${lead}: stage=${stage} iter=${iteration} elapsed=${elapsed}`, "");
  }
  return [...lines, ...budgetTrajectoryNote(budgetTrajectory)].join("\n");
}
