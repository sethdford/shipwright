/** How `shipwright replay` tells one run. Pure (F1). */
import type { RunEvent } from "../../../shared/kernel/run-history";
import type { RunSummary } from "../../../shared/kernel/run-summary";

const STATUS_WORDS: Readonly<Record<RunSummary["status"], string>> = {
  running: "is still running",
  waiting: "waits for a person to approve a stage",
  success: "succeeded",
  failure: "failed",
  stopped: "stopped before it ended",
};

const firstLine = (text: string | undefined): string => (text ?? "").split("\n")[0]?.trim() ?? "";
const money = (usd: number): string => `$${usd.toFixed(2)}`;
const endedStages = (events: readonly RunEvent[]): readonly RunEvent[] =>
  events.filter((e) => e.type === "stage.completed" || e.type === "stage.failed");

export function renderRunList(runs: readonly RunSummary[]): string {
  if (runs.length === 0) return "No pipeline runs recorded.";
  const lines = [...runs].reverse().map((run) => {
    const what = run.issue ? `#${run.issue}` : firstLine(run.goal) || run.id;
    return `  ${what}  ${run.status}  ${run.pipeline ?? "standard"}  ${run.durationS}s  ${run.startedAt}`;
  });
  return ["Pipeline runs:", ...lines].join("\n");
}

export function renderRunShow(run: RunSummary, events: readonly RunEvent[]): string {
  const goal = firstLine(run.goal);
  return [
    `Pipeline Replay — Issue #${run.issue}`,
    `Pipeline Type: ${run.pipeline ?? "standard"}  Model: ${run.model ?? "not recorded"}`,
    ...(goal ? [`Goal: ${goal}`] : []),
    "Stages:",
    ...endedStages(events).map((e) => `  - ${e.stage}: ${e.result} (${e.duration_s ?? 0}s)`),
    `Result: ${run.status} (${run.durationS}s, ${money(run.costUsd)})`,
    ...(run.prUrl ? [`Pull request: ${run.prUrl}`] : []),
  ].join("\n");
}

export function renderRunExport(run: RunSummary, events: readonly RunEvent[]): string {
  return [
    `# Pipeline Report — Issue #${run.issue}`,
    "",
    "| Stage | Result | Duration (s) |",
    "|---|---|---|",
    ...endedStages(events).map((e) => `| ${e.stage} | ${e.result} | ${e.duration_s ?? 0} |`),
    "",
    "## Events",
    "```json",
    JSON.stringify(events, null, 2),
    "```",
  ].join("\n");
}

export function renderNarrative(run: RunSummary): string {
  const repairs = run.selfHealCycles > 0 ? ` after ${run.selfHealCycles} repair round(s)` : "";
  const did = run.merged ? "It merged" : "It opened";
  const pr = run.prUrl ? ` ${did} ${run.prUrl}.` : "";
  const last = run.lastStage ? ` Its last stage was ${run.lastStage}.` : "";
  return `The pipeline for issue #${run.issue} ${STATUS_WORDS[run.status]}${repairs}, with ${run.stages.length} stages completed in ${run.durationS}s for ${money(run.costUsd)}.${pr}${last}`;
}

export function renderComparison(a: RunSummary, b: RunSummary): string {
  const row = (label: string, left: unknown, right: unknown) =>
    `  ${label.padEnd(14)} ${String(left).padEnd(18)} ${right}`;
  return [
    row("", `#${a.issue}`, `#${b.issue}`),
    row("Result", a.status, b.status),
    row("Pipeline", a.pipeline ?? "standard", b.pipeline ?? "standard"),
    row("Stages", a.stages.length, b.stages.length),
    row("Last stage", a.lastStage ?? "none", b.lastStage ?? "none"),
    row("Repair rounds", a.selfHealCycles, b.selfHealCycles),
    row("Duration", `${a.durationS}s`, `${b.durationS}s`),
    row("Cost", money(a.costUsd), money(b.costUsd)),
  ].join("\n");
}
