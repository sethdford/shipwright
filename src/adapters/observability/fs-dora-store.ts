import type { DoraEvent, DoraStore } from "../../contexts/observability";
import type { RunEvent } from "../../shared/kernel/run-history";
import { RunHistoryReader } from "../state/run-history-reader";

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
    iterationNum: asNumber(event.iteration_num) ?? asNumber(event.iteration),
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
  private readonly history: RunHistoryReader;

  constructor(
    homeDir: string,
    stateDir?: string,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.history = new RunHistoryReader(homeDir, stateDir);
  }

  async hasEventsSource(): Promise<boolean> {
    return this.history.exists();
  }

  async readEvents(): Promise<readonly DoraEvent[]> {
    return this.history.events().map(toDoraEvent);
  }

  now(): Date {
    return this.clock();
  }
}
