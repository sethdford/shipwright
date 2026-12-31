/**
 * What to do next, from what stopped earlier runs (`shipwright retro actions`): the causes that will
 * probably cost the most from here on come first, and one that has not come back for long enough is not
 * an action any more. Pure (F1).
 */
import { shrunk } from "../../../shared/kernel/odds";
import type { PastRun } from "../../../shared/kernel/past-runs";
import { shareOfStages } from "./optimize";
import { NO_REASON, type RetroCause } from "./run-retro";

/** The next runs that a cause is counted for. */
export const AHEAD_RUNS = 20;
/** As unlikely as this, a cause that is still there would not have stayed away for so long. */
const GONE_BELOW = 0.05;

export interface RunAction {
  readonly cause: RetroCause;
  /** Share of the runs up to the last time that it stopped, from 0 to 1. */
  readonly rate: number;
  /** Runs that ended since then without it. */
  readonly runsSince: number;
  /** How likely that is while the cause is still there. */
  readonly luck: number;
  readonly gone: boolean;
  readonly lostSeconds: number;
  readonly lostUsd: number;
  /** Seconds that it will cost in the next runs, if nothing changes. */
  readonly aheadSeconds: number;
}

const READ_LOG = "Find what it was doing: shipwright logs, or the run on GitHub";
/** More than this is a list, not a plan. */
const SHOWN = 5;

const total = (values: readonly (number | undefined)[]): number =>
  values.reduce<number>((sum, v) => sum + (v ?? 0), 0);

function actionFor(cause: RetroCause, past: readonly PastRun[]): RunAction {
  const runsSince = past.filter((run) => run.endedAt > cause.lastEpoch).length;
  const upTo = Math.max(past.length - runsSince, cause.runs.length);
  const rate = shrunk(cause.runs.length, upTo, 0, 1);
  const luck = (1 - rate) ** runsSince;
  const lostSeconds = total(cause.runs.map((run) => run.seconds));
  const gone = luck < GONE_BELOW;
  // As many causes go away after a stop as stay, so each run without it speaks for "gone" (Bayes).
  const there = luck / (luck + 1);
  return {
    cause,
    rate,
    runsSince,
    luck,
    gone,
    lostSeconds,
    lostUsd: total(cause.runs.map((run) => run.costUsd)),
    aheadSeconds: gone ? 0 : there * rate * AHEAD_RUNS * (lostSeconds / cause.runs.length),
  };
}

/** `past` are the ended runs of the same time as the causes. */
export const actionsFrom = (
  causes: readonly RetroCause[],
  past: readonly PastRun[],
): readonly RunAction[] =>
  causes
    .map((cause) => actionFor(cause, past))
    .toSorted((a, b) => b.aheadSeconds - a.aheadSeconds || b.lostSeconds - a.lostSeconds);

const minutes = (seconds: number): string => `${Math.max(1, Math.round(seconds / 60))} min`;
const short = (text: string): string => (text.length > 110 ? `${text.slice(0, 107)}...` : text);

function nextStep({ cause }: RunAction, days: number): string {
  if (cause.outcome === "stopped") {
    return READ_LOG;
  }
  const ghRun = cause.runs.findLast((run) => run.ghRunId)?.ghRunId;
  if (cause.reason === NO_REASON) {
    return ghRun ? `Read what happened: gh run view ${ghRun} --log-failed` : READ_LOG;
  }
  return cause.fixable
    ? `File it, so that a run fixes it: shipwright retro runs --hours ${days * 24} --file`
    : "Not a fault in the code: check the model account, its limits and the network";
}

function actionLines(a: RunAction, days: number, nr: number): string[] {
  const { cause, lostSeconds, lostUsd, runsSince, aheadSeconds } = a;
  const issues = [...new Set(cause.runs.flatMap((r) => (r.issue === undefined ? [] : [r.issue])))];
  const usd = lostUsd > 0 ? ` and $${lostUsd.toFixed(2)}` : "";
  const names = issues.map((i) => `#${i}`).join(", ");
  const of = names ? ` (${names})` : "";
  const back = runsSince === 0 ? "in the newest run" : `${runsSince} run(s) ago`;
  return [
    `  ${nr}. ${cause.stage}: ${short(cause.reason)}`,
    `     Stopped ${cause.runs.length} run(s), last ${back}; took ${minutes(lostSeconds)}${usd}${of}`,
    `     Left alone, it will take about ${minutes(aheadSeconds)} of the next ${AHEAD_RUNS} runs`,
    `     ${nextStep(a, days)}`,
  ];
}

const goneLine = ({ cause, runsSince }: RunAction): string =>
  `  - ${cause.stage}: ${short(cause.reason)} (${cause.runs.length} run(s); ${runsSince} runs since without it)`;

export function renderRunActions(
  actions: readonly RunAction[],
  past: readonly PastRun[],
  days: number,
): string {
  if (past.length === 0)
    return `Improvement Actions:\n  No run ended in the last ${days} days, so there is nothing to improve on.`;
  const shipped = past.filter((run) => run.shipped).length;
  const [open, gone] = [actions.filter((a) => !a.gone), actions.filter((a) => a.gone)];
  const [slowest] = shareOfStages(past).toSorted((a, b) => b.time - a.time);
  return [
    `Improvement Actions (${shipped} of ${past.length} runs shipped in the last ${days} days):`,
    ...(open.length === 0 ? ["  Nothing stops runs now."] : []),
    ...open.slice(0, SHOWN).flatMap((a, i) => actionLines(a, days, i + 1)),
    ...(open.length > SHOWN
      ? [
          `  And ${open.length - SHOWN} smaller ones: about ${minutes(total(open.slice(SHOWN).map((a) => a.aheadSeconds)))} of the next ${AHEAD_RUNS} runs in all`,
        ]
      : []),
    ...(gone.length > 0 ? ["Probably gone, so leave them:", ...gone.map(goneLine)] : []),
    ...(slowest
      ? [
          `Most time goes to ${slowest.stage}: ${Math.round(slowest.time * 100)}% of the last ${Math.min(20, past.length)} runs.`,
        ]
      : []),
  ].join("\n");
}
