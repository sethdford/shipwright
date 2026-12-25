import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeErrorLine } from "../../contexts/learning";
import type {
  BudgetConfigRecord,
  ProgressRecord,
  ProgressSnapshotEntry,
  VitalsStore,
} from "../../contexts/observability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { totalSpend } from "../../shared/kernel/run-history";
import { readJsonFile } from "../files";
import { RunHistoryReader } from "../state/run-history-reader";
import { isRecord } from "./fs-status-files";

/**
 * One error-log line's identity: its own `signature` if it has one, otherwise
 * `type` plus the normalized `error` (the shape `post-tool-use.sh` writes), so
 * repeats that differ only in numbers, paths or hex ids count once.
 */
function errorSignature(line: string): string {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return "unknown";
  }
  if (!isRecord(obj)) return "unknown";
  if (typeof obj.signature === "string") return obj.signature;
  const type = typeof obj.type === "string" ? obj.type : undefined;
  const error = typeof obj.error === "string" ? obj.error : undefined;
  if (type === undefined && error === undefined) return "unknown";
  return `err:${type ?? ""}:${normalizeErrorLine(error ?? "")}`;
}

/** Filesystem + git adapter for `shipwright vitals`. */
export class FsVitalsStore implements VitalsStore {
  readonly defaultStateFile: string;
  readonly defaultArtifactsDir: string;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly homeDir: string,
    private readonly repoDir: string,
    pipelineStateEnv?: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly history: RunHistoryReader = new RunHistoryReader(homeDir),
  ) {
    this.defaultStateFile = pipelineStateEnv || join(repoDir, ".claude", "pipeline-state.md");
    this.defaultArtifactsDir = join(repoDir, ".claude", "pipeline-artifacts");
  }

  async readPipelineState(stateFile: string): Promise<string | null> {
    if (!existsSync(stateFile)) return null;
    try {
      return readFileSync(stateFile, "utf8");
    } catch {
      return null;
    }
  }

  private progressPath(issueNum: string): string {
    return join(this.homeDir, ".shipwright", "progress", `issue-${issueNum}.json`);
  }

  async readProgress(issueNum: string): Promise<ProgressRecord | null> {
    const parsed = readJsonFile(this.progressPath(issueNum));
    if (!isRecord(parsed)) return null;
    const snapshots = Array.isArray(parsed.snapshots)
      ? (parsed.snapshots.filter(isRecord) as ProgressSnapshotEntry[])
      : [];
    const noProgress = typeof parsed.no_progress_count === "number" ? parsed.no_progress_count : 0;
    const lastScore =
      typeof parsed.last_health_score === "number" ? parsed.last_health_score : null;
    return { snapshots, no_progress_count: noProgress, last_health_score: lastScore };
  }

  async writeLastHealthScore(issueNum: string, score: number): Promise<void> {
    const file = this.progressPath(issueNum);
    const parsed = readJsonFile(file);
    if (!isRecord(parsed)) return;
    const tmp = `${file}.tmp.${process.pid}`;
    try {
      writeFileSync(tmp, `${JSON.stringify({ ...parsed, last_health_score: score }, null, 2)}\n`);
      renameSync(tmp, file);
    } catch {
      // Best-effort trajectory persistence.
    }
  }

  async readErrorStats(
    errorLogPath: string,
  ): Promise<{ readonly total: number; readonly unique: number }> {
    if (!existsSync(errorLogPath)) return { total: 0, unique: 0 };
    const lines = readFileSync(errorLogPath, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    if (lines.length === 0) return { total: 0, unique: 0 };
    const sigs = new Set(lines.map(errorSignature));
    return { total: lines.length, unique: sigs.size };
  }

  async readBudgetConfig(): Promise<BudgetConfigRecord | null> {
    const set = (await this.history.events()).findLast((event) => event.type === "cost.budget_set");
    if (set) {
      const daily = typeof set.daily_budget_usd === "number" ? set.daily_budget_usd : 0;
      return { enabled: set.enabled === true, dailyBudgetUsd: daily };
    }
    const parsed = readJsonFile(join(this.homeDir, ".shipwright", "budget.json"));
    if (!isRecord(parsed)) return null;
    return {
      enabled: parsed.enabled === true,
      dailyBudgetUsd: typeof parsed.daily_budget_usd === "number" ? parsed.daily_budget_usd : 0,
    };
  }

  async readTodaySpendUsd(todayEpochSec: number): Promise<number> {
    const today = (await this.history.events()).filter((event) => event.ts_epoch >= todayEpochSec);
    return totalSpend(today) + this.legacySpendUsd(todayEpochSec);
  }

  private legacySpendUsd(todayEpochSec: number): number {
    const parsed = readJsonFile(join(this.homeDir, ".shipwright", "costs.json"));
    if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return 0;
    let total = 0;
    for (const entry of parsed.entries) {
      if (!isRecord(entry)) continue;
      const ts = typeof entry.ts_epoch === "number" ? entry.ts_epoch : 0;
      const cost = typeof entry.cost_usd === "number" ? entry.cost_usd : 0;
      if (ts >= todayEpochSec) total += cost;
    }
    return total;
  }

  async readAverageStageCostUsd(): Promise<number> {
    const costs = (await this.history.events())
      .filter((event) => event.type === "cost.record")
      .map((event) => event.cost_usd ?? 0);
    const sum = costs.reduce((total, cost) => total + cost, 0);
    return sum > 0 ? sum / costs.length : 0.5;
  }

  async readGitDiffInsertions(): Promise<number> {
    try {
      const res = await this.runner.run({ argv: ["git", "diff", "--stat"], cwd: this.repoDir });
      if (res.exitCode !== 0) return 0;
      const lines = res.stdout.trim().split("\n");
      const tail = lines[lines.length - 1] ?? "";
      const match = /(?<!\d)(\d+) insertion/.exec(tail);
      return match?.[1] ? Number.parseInt(match[1], 10) : 0;
    } catch {
      return 0;
    }
  }

  now(): Date {
    return this.clock();
  }
}
