/** Reads the run history from the run journal and the older `events.jsonl` log. Never writes. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  mergeHistories,
  type RunEvent,
  toRunEvent,
  toRunEvents,
} from "../../shared/kernel/run-history";
import { type DaemonHistory, daemonHistory } from "../../shared/kernel/run-summary";
import { resolveDurabilityConfig } from "../durability/open-durability";
import { resolvePaths } from "../paths";
import { asObject, historyRows, type RunHistoryRows, SqliteHistoryRows } from "./run-history-rows";

function present<T>(value: T | null): value is T {
  return value !== null;
}

export class RunHistoryReader {
  private readonly log: string;

  constructor(
    home: string,
    stateDir = join(home, ".shipwright"),
    eventsFile?: string,
    private readonly rows: RunHistoryRows = new SqliteHistoryRows(join(stateDir, "durability.db")),
  ) {
    this.log = eventsFile || join(home, ".shipwright", "events.jsonl");
  }

  /** The history of this deployment: of this machine, or of all machines on a shared database. */
  static fromEnv(env: Readonly<Record<string, string | undefined>>): RunHistoryReader {
    const { home, stateDir } = resolvePaths(env);
    const config = resolveDurabilityConfig(env);
    if (!config.ok) throw new Error(config.error);
    return new RunHistoryReader(home, stateDir, env.EVENTS_FILE, historyRows(config.value));
  }

  exists(): boolean {
    return existsSync(this.log) || this.rows.exists();
  }

  async events(): Promise<readonly RunEvent[]> {
    return mergeHistories(this.logEvents(), toRunEvents(await this.rows.journal()));
  }

  /** With `repo` only of the daemon that works for that repository next to others. */
  async daemon(repo?: string): Promise<DaemonHistory> {
    const events = await this.events();
    return daemonHistory(repo ? events.filter((event) => event.repo === repo) : events);
  }

  /**
   * The issues that wait for a free worker: nobody holds a lease on them. With `repo` only those
   * of the daemon that works for that repository next to others.
   */
  async queuedIssues(repo?: string): Promise<readonly number[]> {
    const queued = await this.queued();
    return queued.filter((item) => !repo || item.repo === repo).map(({ issue }) => issue);
  }

  /** The same for a reader who sees all repositories. */
  async queued(): Promise<readonly { readonly issue: number; readonly repo?: string }[]> {
    const waiting = await this.rows.waitingIssues(Date.now());
    return waiting
      .map(({ issue, repo }) => ({
        issue: Number(issue),
        ...(typeof repo === "string" ? { repo } : {}),
      }))
      .filter(({ issue }) => Number.isFinite(issue));
  }

  private logEvents(): readonly RunEvent[] {
    if (!existsSync(this.log)) return [];
    return readFileSync(this.log, "utf8")
      .split("\n")
      .map(asObject)
      .filter(present)
      .map((line) => toRunEvent(line))
      .filter(present);
  }
}
