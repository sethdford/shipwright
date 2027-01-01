/** What earlier runs of a repository did with each model in one stage. Pure (F1). */
import { WORSE_BY_AT_MOST } from "../../../shared/kernel/model-trial";
import { rateDifference, shrunk } from "../../../shared/kernel/odds";
import type { PastRun } from "../../../shared/kernel/past-runs";

/** Fewer runs than this prove nothing about a model. */
export const PROVEN_RUNS = 10;

export interface ModelRecord {
  readonly model: string;
  /** Runs in which the model did this stage, and how many of them shipped. */
  readonly runs: number;
  readonly shipped: number;
  /** What those runs cost for each one that shipped. Null when none did, or nobody knows the cost. */
  readonly costPerShippedUsd: number | null;
}

const alias = (model: string): string =>
  /haiku|sonnet|opus/.exec(model.toLowerCase())?.[0] ?? model;

/** `stage` is the pipeline's name of the stage. */
export function modelRecords(past: readonly PastRun[], stage: string): readonly ModelRecord[] {
  const byModel = new Map<string, PastRun[]>();
  for (const run of past) {
    // The last try counts: a run that went back to build with another model ended with that one.
    const used = run.stages.findLast((s) => s.stage === stage && s.model)?.model;
    if (used) byModel.set(alias(used), [...(byModel.get(alias(used)) ?? []), run]);
  }
  return [...byModel]
    .map(([model, runs]) => {
      const shipped = runs.filter((run) => run.shipped).length;
      const cost = runs.reduce((sum, run) => sum + run.costUsd, 0);
      const known = shipped > 0 && runs.every((run) => run.costUsd > 0);
      return {
        model,
        runs: runs.length,
        shipped,
        costPerShippedUsd: known ? cost / shipped : null,
      };
    })
    .toSorted((a, b) => b.runs - a.runs);
}

export const isProven = (r: ModelRecord): boolean => r.runs >= PROVEN_RUNS;

const asRate = (r: ModelRecord) => ({ wins: r.shipped, runs: r.runs });
const chance = (r: ModelRecord): number => shrunk(r.shipped, r.runs, 0.5, 2);

function beats(other: ModelRecord, usual: ModelRecord): boolean {
  const { low } = rateDifference(asRate(other), asRate(usual));
  if (low > 0) return true;
  const [theirs, ours] = [other.costPerShippedUsd, usual.costPerShippedUsd];
  return theirs !== null && ours !== null && theirs < ours && low >= -WORSE_BY_AT_MOST;
}

/**
 * A model that should take the place of the usual one: both have a record, and it ships more often for
 * sure, or costs less and is not much worse for sure.
 */
export function betterThan(
  usual: ModelRecord | undefined,
  records: readonly ModelRecord[],
): ModelRecord | undefined {
  if (!usual || !isProven(usual)) return undefined;
  return records
    .filter((r) => r.model !== usual.model && isProven(r) && beats(r, usual))
    .toSorted((a, b) => chance(b) - chance(a))[0];
}

export function describeRecord(r: ModelRecord | undefined): string {
  if (!r) return "no earlier run used it here, so nothing proves it";
  const cost = r.costPerShippedUsd === null ? "" : `, $${r.costPerShippedUsd.toFixed(2)} for each`;
  const said = `${r.model} shipped ${r.shipped} of ${r.runs} runs${cost}`;
  return isProven(r) ? said : `${said}; it takes ${PROVEN_RUNS} runs to prove anything`;
}
