/**
 * Sprint retrospective engine domain (`shipwright retro`).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */

export interface RetroEvent {
  readonly ts?: string;
  readonly ts_epoch?: number;
  readonly type?: string;
  readonly result?: string;
  readonly duration_s?: number;
  readonly stages_passed?: number;
  readonly stage?: string;
  readonly agent?: string;
}

export interface SprintAnalysis {
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  /** Null when no run finished: no data is not a perfect score. */
  readonly quality_score: number | null;
  readonly retries: number;
  readonly avg_duration_s: number;
  readonly slowest_stage: string | null;
  readonly agents: readonly string[];
}

export function formatRetroDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

const FINISHED = ["pipeline.completed", "pipeline_complete", "pipeline_failed"];
const RETRIED = ["pipeline.self_heal", "pipeline.retry"];

const hasFailed = (e: RetroEvent): boolean =>
  e.type === "pipeline_failed" || e.result === "failure" || e.result === "failed";

function slowestStage(events: readonly RetroEvent[]): string | null {
  let slowest: { readonly stage: string; readonly seconds: number } | null = null;
  for (const { stage, duration_s: seconds } of events) {
    if (!stage || typeof seconds !== "number") continue;
    if (!slowest || seconds > slowest.seconds) slowest = { stage, seconds };
  }
  return slowest?.stage ?? null;
}

export function analyzeSprintEvents(events: readonly RetroEvent[]): SprintAnalysis {
  const finished = events.filter((e) => FINISHED.includes(e.type ?? ""));
  const total = finished.length;
  const failed = finished.filter(hasFailed).length;
  const succeeded = total - failed;
  const seconds = finished.reduce((sum, e) => sum + (e.duration_s ?? 0), 0);
  return {
    total,
    succeeded,
    failed,
    quality_score: total > 0 ? Math.round((succeeded / total) * 100) : null,
    retries: events.filter((e) => RETRIED.includes(e.type ?? "")).length,
    avg_duration_s: total > 0 ? Math.round(seconds / total) : 0,
    slowest_stage: slowestStage(events),
    agents: [...new Set(events.flatMap((e) => (e.agent ? [e.agent] : [])))],
  };
}

export function generateImprovementActions(analysis: SprintAnalysis): readonly string[] {
  const actions: string[] = [];
  if (analysis.quality_score === null)
    return ["No finished runs in this period, so there is nothing to improve on."];
  if (analysis.quality_score < 70 || analysis.failed > 0) {
    actions.push(
      `Improve pipeline success rate (currently ${analysis.quality_score}%, ${analysis.failed} failed run(s)).`,
    );
  }
  if (analysis.retries >= 3) {
    actions.push(
      `Reduce retry count (${analysis.retries} retries observed) by tightening pre-code spec checks.`,
    );
  }
  if (analysis.slowest_stage) {
    actions.push(`Optimize slowest stage '${analysis.slowest_stage}' to reduce cycle time.`);
  }
  if (actions.length === 0) {
    actions.push("Maintain current cadence — all observed sprint metrics are healthy.");
  }
  return actions;
}

export function renderRetroHelp(): string {
  return [
    "shipwright retro — Autonomous Sprint Retrospective Engine",
    "",
    "Usage: shipwright retro <subcommand> [options]",
    "",
    "Subcommands:",
    "  summary     Analyze recent sprint pipeline outcomes (JSON + summary)",
    "  actions     Generate concrete improvement actions from sprint data",
    "  history     List saved retrospective reports",
    "  generate    Save a new retrospective markdown report",
    "  runs        Group the runs that did not ship by cause (--hours N, default 24); --file files an issue per fixable cause",
    "  help        Show this help message",
  ].join("\n");
}

export function renderRetroSummary(analysis: SprintAnalysis): string {
  const quality = analysis.quality_score === null ? "no data" : `${analysis.quality_score}%`;
  return [
    `▸ Sprint Summary (${analysis.total} runs, quality=${quality}, avg=${formatRetroDuration(analysis.avg_duration_s)})`,
    JSON.stringify(analysis),
  ].join("\n");
}

export function renderRetroActions(analysis: SprintAnalysis): string {
  const actions = generateImprovementActions(analysis);
  return ["Improvement Actions:", ...actions.map((a) => `  - ${a}`)].join("\n");
}

export function renderRetroHistory(files: readonly string[]): string {
  if (files.length === 0) return "No retrospectives saved yet.";
  return ["Saved Retrospectives:", ...files.map((f) => `  - ${f}`)].join("\n");
}
