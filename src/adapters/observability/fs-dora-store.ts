import type { DoraEvent, DoraStore } from "../../contexts/observability";
import type { RunEvent } from "../../shared/kernel/run-history";
import type { RunHistoryReader } from "../state/run-history-reader";

function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function toDoraEvent(event: RunEvent): DoraEvent {
  return {
    type: event.type,
    tsEpoch: event.ts_epoch,
    result: event.result,
    outcome: typeof event.outcome === "string" ? event.outcome : undefined,
    durationS: event.duration_s,
    issueId: event.issue === undefined ? undefined : String(event.issue),
    iterationNum: [event.iteration_num, event.iterations, event.iteration]
      .map(asNumber)
      .find(Boolean),
    inputTokens: asNumber(event.context_input_tokens),
    cachedTokens: asNumber(event.cached_tokens),
    costUsd: event.cost_usd,
    amountUsd: asNumber(event.amount_usd),
    selfHealCycles: asNumber(event.self_heal_cycles),
    model: event.model,
    stage: event.stage,
    mutationScorePct: asNumber(event.mutation_score_pct) ?? asNumber(event.scorePct),
  };
}

/** Read-only DORA event store over the run history. */
export class FsDoraStore implements DoraStore {
  constructor(
    private readonly history: RunHistoryReader,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async hasEventsSource(): Promise<boolean> {
    return this.history.exists();
  }

  async readEvents(): Promise<readonly DoraEvent[]> {
    return (await this.history.events()).map(toDoraEvent);
  }

  now(): Date {
    return this.clock();
  }
}
