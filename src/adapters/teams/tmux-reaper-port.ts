/** F5-compliant tmux + filesystem + Durability adapter for `shipwright reaper`. */
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type PidLockResult,
  parseTmuxPaneLines,
  parseTmuxWindowLines,
  type ReaperPort,
  type TmuxPaneRow,
  type TmuxWindowRow,
} from "../../contexts/teams";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { ok } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { withStateLease } from "../state/state-lease";

const REAPER_EVENTS_RUN = "teams:reaper:events";
const PANE_FORMAT =
  "#{window_name}|#{pane_title}|#{pane_pid}|#{pane_current_command}|#{pane_active}|#{pane_idle}|#{pane_dead}|#{pane_id}";
const WIN_FORMAT = "#{session_name}:#{window_index} #{window_name} #{window_panes}";

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class TmuxReaperPort implements ReaperPort {
  private readonly home: string;
  private readonly pidFile: string;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    env: Readonly<Record<string, string | undefined>>,
  ) {
    this.home = resolvePaths(env).home;
    this.pidFile = join(this.home, ".sw-reaper.pid");
  }

  async listPanes(): Promise<readonly TmuxPaneRow[]> {
    const res = await this.runner.run({
      argv: ["tmux", "list-panes", "-a", "-F", PANE_FORMAT],
      timeoutMs: 5_000,
    });
    return res.exitCode === 0 ? parseTmuxPaneLines(res.stdout) : [];
  }

  async listWindows(): Promise<readonly TmuxWindowRow[]> {
    const res = await this.runner.run({
      argv: ["tmux", "list-windows", "-a", "-F", WIN_FORMAT],
      timeoutMs: 5_000,
    });
    return res.exitCode === 0 ? parseTmuxWindowLines(res.stdout) : [];
  }

  async killPane(paneId: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["tmux", "kill-pane", "-t", paneId],
      timeoutMs: 5_000,
    });
    return res.exitCode === 0;
  }

  async killWindow(target: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["tmux", "kill-window", "-t", target],
      timeoutMs: 5_000,
    });
    return res.exitCode === 0;
  }

  listTeamDirs(): readonly string[] {
    const teamsDir = join(this.home, ".claude", "teams");
    if (!existsSync(teamsDir)) return [];
    try {
      return readdirSync(teamsDir).filter((name) => {
        try {
          return statSync(join(teamsDir, name)).isDirectory();
        } catch {
          return false;
        }
      });
    } catch {
      return [];
    }
  }

  hasTaskDir(teamName: string): boolean {
    return existsSync(join(this.home, ".claude", "tasks", teamName));
  }

  removeTeamDir(teamName: string): boolean {
    try {
      rmSync(join(this.home, ".claude", "teams", teamName), { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  removeTaskDir(teamName: string): boolean {
    try {
      rmSync(join(this.home, ".claude", "tasks", teamName), { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  appendLog(logFile: string, message: string): void {
    const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
    try {
      appendFileSync(logFile, `[${stamp}] ${message}\n`, "utf8");
    } catch {
      // Best-effort log append
    }
  }

  acquirePidLock(): PidLockResult {
    if (existsSync(this.pidFile)) {
      const existing = Number.parseInt(readFileSync(this.pidFile, "utf8").trim(), 10);
      if (Number.isInteger(existing) && existing > 0 && isProcessAlive(existing)) {
        return { acquired: false, existingPid: existing, pidFile: this.pidFile };
      }
      rmSync(this.pidFile, { force: true });
    }
    writeFileSync(this.pidFile, `${process.pid}\n`, "utf8");
    return { acquired: true, pidFile: this.pidFile };
  }

  releasePidLock(): void {
    rmSync(this.pidFile, { force: true });
  }

  currentPid(): number {
    return process.pid;
  }

  nowTimeStr(): string {
    return new Date().toISOString().slice(11, 19);
  }

  sleepMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async emitEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, REAPER_EVENTS_RUN, async (fence) => {
      await this.durability.journal.append(fence, {
        at: new Date().toISOString(),
        type,
        data,
      });
      return ok(undefined);
    }).catch(() => {});
  }
}

export function buildReaperPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
): TmuxReaperPort {
  return new TmuxReaperPort(new BunProcessRunner(), durability, env);
}
