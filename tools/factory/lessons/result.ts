/** What the comparison of runs with and without lessons says. */
import { evaluateLessonTrial } from "../../../src/contexts/learning/domain/lesson-trial";
import type { LessonRecord } from "../../../src/contexts/learning/domain/run-lessons";
import type { JournalEntry } from "../evidence";

export type Side = "with" | "without";

export interface Built {
  readonly issue: string;
  readonly side: Side;
  readonly round: number;
  /** Null when the hidden test passes, or else why not. */
  readonly wrong: string | null;
  /** The run never got far enough to judge the model: no sign-in, no answer, out of time. */
  readonly broken: boolean;
  readonly iterations: number;
  /** Failed checks that sent the change back to the build. */
  readonly repairs: number;
  readonly costUsd: number;
  readonly seconds: number;
  /** Whether the lesson for this issue was among those that the run was given. */
  readonly given: boolean;
}

const number = (x: unknown): number => (typeof x === "number" ? x : 0);

/** Iterations, repairs and lessons of the one run in a journal. */
export function readRun(journal: readonly JournalEntry[], signature: string | undefined) {
  const of = (type: string) => journal.filter((e) => e.type === type);
  const offers = of("learning.run-lesson").filter((e) => e.data.kind === "offer" && e.data.shown);
  return {
    iterations: of("loop.iteration").length,
    repairs: of("stage.failed").length,
    given: offers.some((e) => [e.data.signatures].flat().includes(signature)),
    offered: offers.length > 0,
    seconds: number(of("daemon.reap").at(-1)?.data.duration_s),
  };
}

function records(all: readonly Built[]): readonly LessonRecord[] {
  return all.flatMap((b): LessonRecord[] => {
    const base = { repo: "shop", runId: `${b.issue}-${b.side}-${b.round}`, at: "" };
    return [
      { ...base, kind: "offer", shown: b.side === "with", signatures: [] },
      {
        ...{ ...base, kind: "result", success: b.wrong === null },
        ...{ repairs: b.repairs, costUsd: b.costUsd },
      },
    ];
  });
}

function sideRow(side: Side, all: readonly Built[]): string {
  const own = all.filter((b) => b.side === side);
  const mean = (f: (b: Built) => number) =>
    own.reduce((sum, b) => sum + f(b), 0) / Math.max(1, own.length);
  const right = own.filter((b) => b.wrong === null).length;
  return [
    `${side.padEnd(8)} lessons: ${right} of ${own.length} right`,
    `${mean((b) => b.iterations).toFixed(2)} iterations`,
    `${mean((b) => b.repairs).toFixed(2)} failed stages`,
    `$${mean((b) => b.costUsd).toFixed(3)}`,
    `${mean((b) => b.seconds).toFixed(0)} s for each run`,
  ].join(", ");
}

/** The mean difference in cost within each issue and round, and its 95% interval. */
export function costDifference(all: readonly Built[]) {
  const without = new Map(
    all.filter((b) => b.side === "without").map((b) => [`${b.issue}-${b.round}`, b.costUsd]),
  );
  const diffs = all.flatMap((b) => {
    const other = without.get(`${b.issue}-${b.round}`);
    return b.side === "with" && other !== undefined ? [b.costUsd - other] : [];
  });
  const n = diffs.length;
  const mean = diffs.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const spread = Math.sqrt(diffs.reduce((a, d) => a + (d - mean) ** 2, 0) / Math.max(1, n - 1));
  return { n, mean, half: (2.1 * spread) / Math.sqrt(Math.max(1, n)) };
}

export function compared(every: readonly Built[]): string {
  const all = every.filter((b) => !b.broken);
  const trial = evaluateLessonTrial(records(all));
  const points = (x: number) => `${(x * 100).toFixed(0)}`;
  const cost = costDifference(all);
  const names = [...new Set(all.map((b) => b.issue))].sort();
  const each = names.map((name) => {
    const cell = (side: Side) => {
      const own = all.filter((b) => b.issue === name && b.side === side);
      return `${side} ${own.filter((b) => b.wrong === null).length}/${own.length}`;
    };
    return `  ${name.padEnd(14)} ${cell("with")}, ${cell("without")}`;
  });
  const fits = all.filter((b) => b.side === "with");
  return [
    sideRow("with", all),
    sideRow("without", all),
    `Right answers changed by ${points(trial.gain)} points, 95% interval ${points(trial.low)} to ${points(trial.high)}: ${trial.verdict}`,
    `Cost changed by $${cost.mean.toFixed(3)} for each run, 95% interval ±$${cost.half.toFixed(3)} (${cost.n} pairs)`,
    `The lesson for the issue was given in ${fits.filter((b) => b.given).length} of ${fits.length} runs with lessons`,
    `Broken runs, left out: ${every.length - all.length}`,
    ...each,
  ].join("\n");
}
