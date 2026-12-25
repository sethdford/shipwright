/** Pure F1: what the runs on GitHub spent, for `shipwright cost show`. */
import type { RunEvent } from "../../../shared/kernel/run-history";
import type { CostRecord } from "./cost";

/** Both carry what one attempt spent: a run that waits for a person has spent money too. */
const ATTEMPT_ENDED = new Set(["pipeline.completed", "pipeline.waiting"]);

const issueOf = (e: RunEvent): string => String(e.issue ?? "");
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** The ledger has a row that the same run wrote: same issue, while the run was going. */
function inLedger(run: RunEvent, ledger: readonly CostRecord[]): boolean {
  const start = run.ts_epoch - count(run.duration_s);
  return ledger.some(
    (row) => row.issue === issueOf(run) && row.tsEpoch >= start && row.tsEpoch <= run.ts_epoch,
  );
}

/**
 * A GitHub runner loses its cost ledger when the job ends; only the run's last event reaches the
 * shared event log, with `gh_run_id`. One cost row per such event, unless the ledger has the run.
 * The event names no model, because a run uses several.
 */
export function githubRunCosts(
  events: readonly RunEvent[],
  ledger: readonly CostRecord[],
): readonly CostRecord[] {
  return events
    .filter((e) => ATTEMPT_ENDED.has(e.type) && e.gh_run_id && count(e.cost_usd) > 0)
    .filter((e) => !inLedger(e, ledger))
    .map((e) => ({
      inputTokens: count(e.input_tokens),
      outputTokens: count(e.output_tokens),
      model: "unknown",
      stage: "pipeline",
      issue: issueOf(e),
      costUsd: count(e.cost_usd),
      costSource: "reported",
      ts: e.ts,
      tsEpoch: e.ts_epoch,
    }));
}
