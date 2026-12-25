import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  computeTemplateWeights,
  ofRepo,
  outcomesOfRuns,
  recentQuality,
  recurringSymptoms,
} from "../../contexts/learning";
import {
  type DaemonActiveJobView,
  type DaemonCompletedJobView,
  type DaemonEvent,
  type DaemonObservabilityReader,
  type LegacyDaemonState,
  type QualityMemory,
  type RecurringFailureEntry,
  type TemplateWeight,
  toDaemonEvent,
} from "../../contexts/orchestration";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import type { RunEvent } from "../../shared/kernel/run-history";
import { summarizeRuns } from "../../shared/kernel/run-summary";
import type { RunHistoryReader } from "../state/run-history-reader";

function readJsonFile(path: string): unknown | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Read-only: the run history, and the files of the older daemon and of the project. */
export class FsDaemonObservabilityReader implements DaemonObservabilityReader {
  constructor(
    private readonly stateDir: string,
    private readonly legacyDir: string,
    /** The scripts of the project that the daemon works on. */
    private readonly projectScripts: string,
    private readonly history: RunHistoryReader,
    /** The name under which runs of this repository are written. */
    private readonly repo: () => Promise<string>,
    /** Set when daemons of several repositories share the state folder. */
    private readonly scope = "",
  ) {}

  queuedIssues(): Promise<readonly number[]> {
    return this.history.queuedIssues(this.scope);
  }

  private pickExisting(filename: string): string | null {
    const primary = join(this.stateDir, filename);
    if (existsSync(primary)) return primary;
    const legacy = join(this.legacyDir, filename);
    return existsSync(legacy) ? legacy : null;
  }

  async events(): Promise<Result<readonly DaemonEvent[], AdapterError>> {
    try {
      return ok((await this.history.events()).map((e) => toDaemonEvent(e.type, e.ts, e)));
    } catch (e) {
      return err({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
    }
  }

  async readLegacyState(): Promise<LegacyDaemonState | null> {
    const path = this.pickExisting("daemon-state.json");
    if (!path) return null;
    const raw = readJsonFile(path);
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    const activeJobs = Array.isArray(r.active_jobs)
      ? (r.active_jobs as Record<string, unknown>[]).map(
          (j): DaemonActiveJobView => ({
            issue: Number(j.issue ?? 0),
            title: String(j.title ?? "—"),
            startedAt: String(j.started_at ?? ""),
          }),
        )
      : [];
    const queued = Array.isArray(r.queued)
      ? r.queued.map((n) => Number(n)).filter(Number.isFinite)
      : [];
    const completed = Array.isArray(r.completed)
      ? (r.completed as Record<string, unknown>[]).map(
          (c): DaemonCompletedJobView => ({
            issue: Number(c.issue ?? 0),
            result: String(c.result ?? "unknown"),
            duration: String(c.duration ?? "—"),
          }),
        )
      : [];
    return {
      startedAt: typeof r.started_at === "string" ? r.started_at : "unknown",
      lastPoll: typeof r.last_poll === "string" ? r.last_poll : "never",
      activeJobs,
      queued,
      completed,
    };
  }

  async readLogTail(lines: number): Promise<readonly string[] | null> {
    const path = this.pickExisting("daemon.log");
    if (!path) return null;
    const content = readFileSync(path, "utf8");
    const all = content.split("\n");
    if (all.at(-1) === "") all.pop();
    return all.slice(-lines);
  }

  /** What the runs of this repository say; nothing while the history cannot be read. */
  private async ownHistory(): Promise<readonly RunEvent[]> {
    try {
      return ofRepo(await this.history.events(), await this.repo());
    } catch {
      return [];
    }
  }

  async readQualityMemory(): Promise<QualityMemory | null> {
    return recentQuality(await this.ownHistory());
  }

  async readTemplateWeights(): Promise<Readonly<Record<string, TemplateWeight>> | null> {
    const outcomes = outcomesOfRuns(summarizeRuns(await this.ownHistory()), []);
    if (outcomes.length === 0) return null;
    const { weights } = computeTemplateWeights(outcomes, "");
    return Object.fromEntries(
      Object.entries(weights).map(([template, { runs, success_rate }]) => [
        template,
        { sampleSize: runs, successRate: success_rate },
      ]),
    );
  }

  async readScriptNames(): Promise<readonly string[]> {
    if (!existsSync(this.projectScripts)) return [];
    return readdirSync(this.projectScripts).filter((f) => f.startsWith("sw-") && f.endsWith(".sh"));
  }

  async readRecurringFailures(): Promise<readonly RecurringFailureEntry[]> {
    return recurringSymptoms(await this.ownHistory(), Date.now()).map(
      ({ symptom, issues, ...rest }) => ({ pattern: symptom, seenCount: issues, ...rest }),
    );
  }
}
