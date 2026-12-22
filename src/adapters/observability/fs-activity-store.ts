import type { ActivityEvent, ActivityStore } from "../../contexts/observability";
import type { RunEvent } from "../../shared/kernel/run-history";
import { RunHistoryReader } from "../state/run-history-reader";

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
  private readonly history: RunHistoryReader;

  constructor(
    homeDir: string,
    stateDir?: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly watchIntervalMs = WATCH_INTERVAL_MS,
  ) {
    this.history = new RunHistoryReader(homeDir, stateDir);
  }

  async hasEventsSource(): Promise<boolean> {
    return this.history.exists();
  }

  async readEvents(): Promise<readonly ActivityEvent[]> {
    return this.history.events().map(toActivityEvent);
  }

  watchEvents(onEvent: (event: ActivityEvent) => void): Promise<void> {
    let shown = this.history.events().length;
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        const events = this.history.events();
        for (const event of events.slice(shown)) onEvent(toActivityEvent(event));
        shown = events.length;
      }, this.watchIntervalMs);
      const stop = () => {
        clearInterval(timer);
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        resolve();
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    });
  }

  now(): Date {
    return this.clock();
  }
}
