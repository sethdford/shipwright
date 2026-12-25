import { existsSync, readdirSync, readFileSync, watch } from "node:fs";
import { join } from "node:path";
import type {
  DaemonActiveJobView,
  DaemonCompletedJobView,
  DaemonEvent,
  DaemonObservabilityReader,
  LegacyDaemonState,
  QualityMemory,
  RecurringFailureEntry,
  TemplateWeight,
} from "../../contexts/orchestration";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import type { RunHistoryReader } from "../state/run-history-reader";

function parseEventLine(line: string): DaemonEvent | null {
  try {
    const raw = JSON.parse(line) as Record<string, unknown>;
    if (typeof raw.type !== "string") return null;
    return {
      type: raw.type,
      ...(typeof raw.ts === "string" ? { ts: raw.ts } : {}),
      ...(typeof raw.ts_epoch === "number" ? { tsEpoch: raw.ts_epoch } : {}),
      ...(typeof raw.result === "string" ? { result: raw.result } : {}),
      ...(typeof raw.duration_s === "number" ? { durationS: raw.duration_s } : {}),
      ...(typeof raw.stage === "string" ? { stage: raw.stage } : {}),
      ...(typeof raw.issue === "string" || typeof raw.issue === "number"
        ? { issue: raw.issue }
        : {}),
      ...(typeof raw.cycle === "number" ? { cycle: raw.cycle } : {}),
      ...(typeof raw.passed === "boolean" || typeof raw.passed === "string"
        ? { passed: raw.passed }
        : {}),
    };
  } catch {
    return null;
  }
}

function readJsonFile(path: string): unknown | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Read-only observability adapter for legacy daemon files, logs, memory, and scripts. */
function recurringFailures(raw: unknown): readonly RecurringFailureEntry[] {
  const patterns = (raw as { patterns?: unknown } | null)?.patterns;
  if (!Array.isArray(patterns)) return [];
  return (patterns as Record<string, unknown>[]).flatMap(({ pattern, count, stage }) =>
    typeof pattern === "string" && typeof count === "number"
      ? [{ pattern, stage: typeof stage === "string" ? stage : "unknown", seenCount: count }]
      : [],
  );
}

export class FsDaemonObservabilityReader implements DaemonObservabilityReader {
  constructor(
    private readonly stateDir: string,
    private readonly legacyDir: string,
    /** The scripts of the project that the daemon works on. */
    private readonly projectScripts: string,
    private readonly history: RunHistoryReader,
  ) {}

  queuedIssues(): Promise<readonly number[]> {
    return this.history.queuedIssues();
  }

  private pickExisting(filename: string): string | null {
    const primary = join(this.stateDir, filename);
    if (existsSync(primary)) return primary;
    const legacy = join(this.legacyDir, filename);
    return existsSync(legacy) ? legacy : null;
  }

  async readLegacyEvents(): Promise<Result<readonly DaemonEvent[] | null, AdapterError>> {
    const path = this.pickExisting("events.jsonl");
    if (!path) return ok(null);
    try {
      const events: DaemonEvent[] = [];
      for (const line of readFileSync(path, "utf8").split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parsed = parseEventLine(trimmed);
        if (parsed) events.push(parsed);
      }
      return ok(events);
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

  async followLog(onLine: (line: string) => void): Promise<void> {
    const path = this.pickExisting("daemon.log");
    if (!path) return;
    const initial = await this.readLogTail(50);
    for (const line of initial ?? []) onLine(line);
    let offset = readFileSync(path, "utf8").length;
    await new Promise<void>((resolve) => {
      const watcher = watch(path, () => {
        const text = readFileSync(path, "utf8");
        if (text.length <= offset) return;
        for (const line of text.slice(offset).split("\n").filter(Boolean)) onLine(line);
        offset = text.length;
      });
      process.once("SIGINT", () => {
        watcher.close();
        resolve();
      });
    });
  }

  async readQualityMemory(): Promise<QualityMemory | null> {
    const path = this.pickExisting("quality-scores.jsonl");
    if (!path) return null;
    const rows = readFileSync(path, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-10)
      .map((l) => {
        try {
          return JSON.parse(l) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((x): x is Record<string, unknown> => x !== null);
    if (rows.length === 0) return null;
    const avgScore =
      rows.reduce((sum, r) => sum + (typeof r.score === "number" ? r.score : 0), 0) / rows.length;
    const criticalFindings = rows.reduce(
      (sum, r) => sum + (typeof r.critical === "number" ? r.critical : 0),
      0,
    );
    return { avgScore, criticalFindings };
  }

  /** What `shipwright optimize` learned, in the form in which it writes it. */
  async readTemplateWeights(): Promise<Readonly<Record<string, TemplateWeight>> | null> {
    const path = this.pickExisting("optimization/template-weights.json");
    if (!path) return null;
    const { weights } = (readJsonFile(path) ?? {}) as { weights?: unknown };
    if (typeof weights !== "object" || weights === null) return null;
    const out: Record<string, TemplateWeight> = {};
    for (const [k, v] of Object.entries(weights as Record<string, unknown>)) {
      if (typeof v !== "object" || v === null) continue;
      const obj = v as Record<string, unknown>;
      out[k] = {
        sampleSize: typeof obj.runs === "number" ? obj.runs : 0,
        successRate: typeof obj.success_rate === "number" ? obj.success_rate : 0,
      };
    }
    return out;
  }

  async readScriptNames(): Promise<readonly string[]> {
    if (!existsSync(this.projectScripts)) return [];
    return readdirSync(this.projectScripts).filter((f) => f.startsWith("sw-") && f.endsWith(".sh"));
  }

  async readRecurringFailures(): Promise<readonly RecurringFailureEntry[]> {
    const memDir = join(this.legacyDir, "memory");
    if (!existsSync(memDir)) return [];
    return readdirSync(memDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        recurringFailures(readJsonFile(join(memDir, entry.name, "failures.json"))),
      );
  }
}
