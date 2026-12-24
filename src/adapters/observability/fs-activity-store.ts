import type { ActivityEvent, ActivityStore } from "../../contexts/observability";
import type { RunEvent } from "../../shared/kernel/run-history";
import type { RunHistoryReader } from "../state/run-history-reader";

const WATCH_INTERVAL_MS = 2000;

function asStr(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

function toActivityEvent(event: RunEvent): ActivityEvent {
  return {
    ts: event.ts,
    tsEpoch: event.ts_epoch,
    type: event.type,
    agent: asStr(event.agent_id) ?? asStr(event.agent) ?? "system",
    stage: event.stage,
    team: asStr(event.team),
    issue: asStr(event.issue),
    pipeline: event.pipeline,
    result: event.result,
    durationS: asStr(event.duration_s),
    file: asStr(event.file),
    count: asStr(event.count),
    reason: asStr(event.reason),
    message: asStr(event.message),
  };
}

/** Read-only activity store over the run history. */
export class FsActivityStore implements ActivityStore {
  constructor(
    private readonly history: RunHistoryReader,
    private readonly clock: () => Date = () => new Date(),
    private readonly watchIntervalMs = WATCH_INTERVAL_MS,
  ) {}

  async hasEventsSource(): Promise<boolean> {
    return this.history.exists();
  }

  async readEvents(): Promise<readonly ActivityEvent[]> {
    return (await this.history.events()).map(toActivityEvent);
  }

  async watchEvents(onEvent: (event: ActivityEvent) => void): Promise<void> {
    let shown = (await this.history.events()).length;
    const { promise: stopped, resolve } = Promise.withResolvers<"stopped">();
    const stop = () => resolve("stopped");
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    while ((await Promise.race([stopped, Bun.sleep(this.watchIntervalMs)])) !== "stopped") {
      const events = await this.history.events();
      for (const event of events.slice(shown)) onEvent(toActivityEvent(event));
      shown = events.length;
    }
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  now(): Date {
    return this.clock();
  }
}
