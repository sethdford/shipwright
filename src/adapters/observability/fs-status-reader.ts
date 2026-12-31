import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type DaemonStateSnapshot,
  type DatabaseStatusRecord,
  type DevelopersStatusRecord,
  type HeartbeatRecord,
  parseWorktreePipelineMeta,
  type StatusEventRecord,
  type StatusReader,
  type TaskListRecord,
  type TeamConfigRecord,
  type TmuxWindowRecord,
  type TrackerConfigRecord,
  type WorktreePipelineMeta,
} from "../../contexts/observability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { readJsonFile } from "../files";
import { daemonIssueLog, daemonPidFile, daemonWorktree } from "../orchestration/daemon-worktree";
import { RunHistoryReader } from "../state/run-history-reader";
import { daemonSnapshot, recentDaemonEvents } from "./daemon-snapshot";
import {
  isRecord,
  parseDaemonStatePayload,
  readHeartbeatsDir,
  readRemoteMachinesFile,
  readTaskLists,
  readTeamConfigs,
  readTrackerConfigFile,
} from "./fs-status-files";

/** Filesystem + subprocess adapter for `shipwright status`. */
export class FsStatusReader implements StatusReader {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly homeDir: string,
    private readonly history: RunHistoryReader = new RunHistoryReader(homeDir),
    private readonly clock: () => Date = () => new Date(),
    private readonly stateDir: string = join(homeDir, ".shipwright"),
  ) {}

  private async isPidAlive(pid: number): Promise<boolean> {
    try {
      const res = await this.runner.run({ argv: ["kill", "-0", String(pid)] });
      return res.exitCode === 0;
    } catch {
      return false;
    }
  }

  async listTmuxWindows(): Promise<readonly TmuxWindowRecord[]> {
    try {
      const res = await this.runner.run({
        argv: [
          "tmux",
          "list-windows",
          "-a",
          "-F",
          "#{session_name}:#{window_index}|#{window_name}|#{window_panes}|#{window_active}",
        ],
      });
      if (res.exitCode !== 0) return [];
      return res.stdout
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => {
          const [session_window = "", name = "", panesRaw = "0", activeRaw = "0"] = line.split("|");
          const panes = Number.parseInt(panesRaw, 10);
          return {
            session_window,
            name,
            panes: Number.isFinite(panes) ? panes : 0,
            active: activeRaw === "1",
            claude: /claude/i.test(name),
          };
        });
    } catch {
      return [];
    }
  }

  async listTeams(): Promise<readonly TeamConfigRecord[]> {
    return readTeamConfigs(this.homeDir);
  }

  async listTaskLists(): Promise<readonly TaskListRecord[]> {
    return readTaskLists(this.homeDir);
  }

  async readDaemonState(): Promise<DaemonStateSnapshot | null> {
    const pid = await this.daemonPid();
    const told = daemonSnapshot(await this.history.daemon(), await this.history.queued(), pid);
    if (told) {
      return {
        ...told,
        active_jobs: told.active_jobs.map((job) => this.withFiles(job)),
        recent_completions: told.recent_completions.map((job) => this.withFiles(job)),
      };
    }
    const parsed = readJsonFile(join(this.homeDir, ".shipwright", "daemon-state.json"));
    return isRecord(parsed) ? parseDaemonStatePayload(parsed, pid !== null, pid) : null;
  }

  /** Where the run of a job works, and what it prints. */
  private withFiles<Job extends { readonly issue: number; readonly repo?: string }>(job: Job) {
    const state = join(this.homeDir, ".shipwright");
    return {
      ...job,
      worktree: daemonWorktree(state, job.issue, job.repo),
      log: daemonIssueLog(state, job.issue, job.repo),
    };
  }

  private async daemonPid(): Promise<number | null> {
    const pidPath = daemonPidFile(join(this.homeDir, ".shipwright"));
    if (!existsSync(pidPath)) return null;
    const pid = Number.parseInt(readFileSync(pidPath, "utf8").trim(), 10);
    return pid > 0 && (await this.isPidAlive(pid)) ? pid : null;
  }

  async readWorktreePipelineState(worktreePath: string): Promise<WorktreePipelineMeta | null> {
    const file = join(worktreePath, ".claude", "pipeline-state.md");
    if (!existsSync(file)) return null;
    try {
      return parseWorktreePipelineMeta(readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  }

  async readRecentEvents(): Promise<readonly StatusEventRecord[]> {
    return recentDaemonEvents(await this.history.events());
  }

  async readTrackerConfig(): Promise<TrackerConfigRecord | null> {
    return readTrackerConfigFile(this.homeDir);
  }

  async listHeartbeats(): Promise<readonly HeartbeatRecord[]> {
    return readHeartbeatsDir(this.homeDir, (pid) => this.isPidAlive(pid));
  }

  async listRemoteMachines(): Promise<readonly Readonly<Record<string, unknown>>[]> {
    return readRemoteMachinesFile(this.homeDir);
  }

  async readConnectedDevelopers(mode: "json" | "human"): Promise<{
    readonly status: DevelopersStatusRecord | null;
    readonly dashboardUrl: string;
    readonly curlAvailable: boolean;
  }> {
    const cfg = readJsonFile(join(this.homeDir, ".shipwright", "team-config.json"));
    const cfgUrl = isRecord(cfg) && typeof cfg.dashboard_url === "string" ? cfg.dashboard_url : "";
    const dashboardUrl = cfgUrl || "http://localhost:8767";
    if (mode === "json" && !cfgUrl) {
      return { status: null, dashboardUrl, curlAvailable: true };
    }
    const endpoint = mode === "json" ? `${dashboardUrl}/api/status` : `${dashboardUrl}/api/team`;
    try {
      const res = await this.runner.run({ argv: ["curl", "-s", "--max-time", "3", endpoint] });
      const parsed = res.stdout.trim() ? JSON.parse(res.stdout) : null;
      if (isRecord(parsed)) {
        const total = typeof parsed.total_online === "number" ? parsed.total_online : 0;
        const devs = Array.isArray(parsed.developers) ? parsed.developers.filter(isRecord) : [];
        return {
          status: { reachable: true, total_online: total, developers: devs },
          dashboardUrl,
          curlAvailable: true,
        };
      }
      return {
        status: { reachable: false, total_online: 0, developers: [] },
        dashboardUrl,
        curlAvailable: true,
      };
    } catch (e) {
      const missing = e instanceof Error && /ENOENT|not found/i.test(e.message);
      return {
        status: missing ? null : { reachable: false, total_online: 0, developers: [] },
        dashboardUrl,
        curlAvailable: !missing,
      };
    }
  }

  private async querySqlite(dbPath: string, sql: string): Promise<string | null> {
    try {
      const res = await this.runner.run({ argv: ["sqlite3", dbPath, sql] });
      return res.exitCode === 0 ? res.stdout.trim() : null;
    } catch {
      return null;
    }
  }

  async readDatabaseStatus(): Promise<DatabaseStatusRecord | null> {
    const dbPath = join(this.stateDir, "durability.db");
    if (!existsSync(dbPath)) return null;
    const wal = await this.querySqlite(dbPath, "PRAGMA journal_mode;");
    if (wal === null) return null;
    const [verRaw, eventsRaw, runsRaw, costsRaw] = await Promise.all([
      this.querySqlite(dbPath, "PRAGMA user_version;"),
      this.querySqlite(dbPath, "SELECT COUNT(*) FROM journal_entries;"),
      this.querySqlite(
        dbPath,
        "SELECT COUNT(DISTINCT run_id) FROM journal_entries WHERE type = 'pipeline.started';",
      ),
      this.querySqlite(
        dbPath,
        "SELECT COUNT(*) FROM journal_entries WHERE type = 'cost.recorded';",
      ),
    ]);
    const int = (v: string | null) => {
      const n = Number.parseInt(v ?? "0", 10);
      return Number.isFinite(n) ? n : 0;
    };
    const size_bytes = statSync(dbPath).size;
    return {
      schema_version: int(verRaw),
      wal_mode: wal || "unknown",
      events: int(eventsRaw),
      runs: int(runsRaw),
      costs: int(costsRaw),
      size_bytes,
    };
  }

  now(): Date {
    return this.clock();
  }
}
