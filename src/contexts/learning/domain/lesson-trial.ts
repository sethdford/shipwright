/**
 * Do lessons help? One run in five that a lesson matches is a control: the lesson is withheld and
 * the run is compared with the others (ADR-0048). The group depends only on the run's id, and a
 * run counts from the moment a lesson first matched, so both groups are alike until then.
 */
import { fnv1a } from "../../../shared/kernel/fnv";
import type { LessonRecord } from "./run-lessons";

export const CONTROL_ONE_IN = 5;
/** Fewer runs than this in either group say nothing. */
export const MIN_RUNS_PER_GROUP = 20;

export const isControlRun = (runId: string): boolean =>
  Number.parseInt(fnv1a(`lesson-trial:${runId}`), 16) % CONTROL_ONE_IN === 0;

export interface TrialGroup {
  readonly runs: number;
  readonly successes: number;
  readonly repairsPerRun: number;
  readonly costPerRun: number;
}

export interface LessonTrial {
  readonly shown: TrialGroup;
  readonly control: TrialGroup;
  /** Success rate with lessons minus without, and its 95% interval (Newcombe). */
  readonly gain: number;
  readonly low: number;
  readonly high: number;
  readonly verdict: "too few runs" | "helps" | "hurts" | "no clear difference";
}

type Finished = { readonly success: boolean; readonly repairs: number; readonly costUsd: number };

function group(runs: readonly Finished[]): TrialGroup {
  const mean = (f: (r: Finished) => number) =>
    runs.length === 0 ? 0 : runs.reduce((n, r) => n + f(r), 0) / runs.length;
  return {
    runs: runs.length,
    successes: runs.filter((r) => r.success).length,
    repairsPerRun: mean((r) => r.repairs),
    costPerRun: mean((r) => r.costUsd),
  };
}

const rate = (g: TrialGroup): number => (g.runs === 0 ? 0 : g.successes / g.runs);

/** Wilson's 95% interval for a success rate. */
function wilson(g: TrialGroup): { readonly low: number; readonly high: number } {
  if (g.runs === 0) return { low: 0, high: 1 };
  const z = 1.96;
  const [p, n] = [rate(g), g.runs];
  const mid = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const scale = 1 + (z * z) / n;
  return { low: (mid - half) / scale, high: (mid + half) / scale };
}

export function evaluateLessonTrial(records: readonly LessonRecord[]): LessonTrial {
  const groupOf = new Map<string, "shown" | "control">();
  const results = new Map<string, Finished>();
  for (const r of records) {
    if (r.kind === "offer" && !groupOf.has(r.runId)) {
      groupOf.set(r.runId, r.shown ? "shown" : "control");
    }
    if (r.kind === "result") results.set(r.runId, r);
  }
  const runsOf = (g: "shown" | "control") =>
    [...results].filter(([id]) => groupOf.get(id) === g).map(([, r]) => r);
  const [shown, control] = [group(runsOf("shown")), group(runsOf("control"))];
  const [s, c] = [wilson(shown), wilson(control)];
  const gain = rate(shown) - rate(control);
  const low = gain - Math.hypot(rate(shown) - s.low, c.high - rate(control));
  const high = gain + Math.hypot(s.high - rate(shown), rate(control) - c.low);
  const enough = Math.min(shown.runs, control.runs) >= MIN_RUNS_PER_GROUP;
  const verdict = enough ? verdictOf(low, high) : "too few runs";
  return { shown, control, gain, low, high, verdict };
}

function verdictOf(low: number, high: number) {
  if (low > 0) return "helps";
  return high < 0 ? "hurts" : "no clear difference";
}

const percent = (x: number): string => `${Math.round(x * 100)}%`;

export function renderLessonTrial(t: LessonTrial): string {
  const row = (name: string, g: TrialGroup) =>
    `  ${name.padEnd(17)}${String(g.runs).padStart(4)} runs  ${percent(rate(g)).padStart(4)} succeeded  ${g.repairsPerRun.toFixed(1)} repairs  $${g.costPerRun.toFixed(2)} per run`;
  const points = (x: number) => (x * 100).toFixed(0);
  const verdict =
    t.verdict === "too few runs"
      ? `  Too few runs to tell: each group needs ${MIN_RUNS_PER_GROUP}.`
      : `  Lessons: ${t.verdict}. Success changed by ${points(t.gain)} points (95% interval ${points(t.low)} to ${points(t.high)}).`;
  return [
    "  Do lessons from earlier runs help? Counts runs that a lesson matched.",
    row("With lessons", t.shown),
    row("Lessons withheld", t.control),
    verdict,
    "",
  ].join("\n");
}
