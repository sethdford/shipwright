import type { VitalsVerdict } from "./outlook";
import type { BudgetTrajectory, VitalsReport } from "./vitals";

const LABELS: Readonly<Record<VitalsVerdict, string>> = {
  unknown: "unknown",
  continue: "healthy",
  warn: "slower or less likely than usual",
  intervene: "unlikely to ship",
  abort: "not worth going on",
  ended: "ended",
};

const minutes = (seconds: number | null): string =>
  seconds === null ? "unknown" : `${Math.max(1, Math.round(seconds / 60))} min`;

function budgetTrajectoryNote(budgetTrajectory: BudgetTrajectory): string[] {
  if (budgetTrajectory === "warn") return ["  ⚠ Budget: may not have enough to finish", ""];
  if (budgetTrajectory === "stop") return ["  ✗ Budget: not enough to continue", ""];
  return [];
}

function scoreLines({ health_score, evidence, verdict }: VitalsReport): string[] {
  if (health_score === null || !evidence) return [`  Chance to ship:  ${LABELS[verdict]}`];
  const { runs, runs_in_this_place: alike, usual_score, low, high } = evidence;
  const place =
    alike > 0
      ? `${alike} of the last ${runs} runs were in this place (95% interval ${low} to ${high}%)`
      : `none of the last ${runs} runs was in this stage for this long`;
  return [
    `  Chance to ship:  ${health_score}%  (${LABELS[verdict]}; a new run: ${usual_score}%)`,
    `    Evidence:      ${place}`,
  ];
}

function paceLines({ pace, evidence, pipeline }: VitalsReport): string[] {
  if (!evidence) return [];
  const usual =
    pace.usual_s === null
      ? "no run that shipped had it"
      : `runs that ship take ${minutes(pace.usual_s)}, one in ten more than ${minutes(pace.slow_s)}`;
  const { to_finish_s: rest, fresh_start_s: fresh } = pace;
  return [
    `    This stage:    ${minutes(pace.in_stage_s)} in ${pipeline.stage}; ${usual}`,
    `    To finish:     ${minutes(rest)} if it ships; a fresh start costs ${minutes(fresh)} for each run that ships`,
  ];
}

export function renderVitalsDashboard(
  report: VitalsReport,
  budgetTrajectory: BudgetTrajectory,
): string {
  const { issue, stage, iteration, elapsed, status } = report.pipeline;
  const { remaining, today_spent } = report.budget;
  const { unique, total } = report.errors;
  const budget =
    remaining === "unlimited"
      ? "no budget set"
      : `$${remaining} remaining ($${today_spent} spent today)`;
  const failures = total === 0 ? "none" : `${total}, of ${unique} kind(s)`;
  const lead = status === "running" || status === "unknown" ? "Active" : `Ended (${status})`;
  return [
    "",
    issue ? `  Pipeline Vitals — issue #${issue}` : "  Pipeline Vitals",
    "  ══════════════════════════════════════════",
    "",
    ...scoreLines(report),
    ...paceLines(report),
    `    Failures:      ${failures}`,
    `    Budget:        ${budget}`,
    "",
    `  Advice:          ${report.recommended_action}`,
    "",
    ...(stage === "unknown"
      ? []
      : [`  ${lead}: stage=${stage} iter=${iteration} elapsed=${elapsed}`, ""]),
    ...budgetTrajectoryNote(budgetTrajectory),
  ].join("\n");
}
