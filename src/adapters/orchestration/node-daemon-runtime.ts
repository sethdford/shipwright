import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { cpus, freemem, loadavg } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
  DaemonRuntimePort,
  PreflightReport,
  SystemResources,
} from "../../contexts/orchestration";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { DaemonLock } from "./daemon-lock";

const REQUIRED_TOOLS = ["git", "jq", "gh", "claude"] as const;
const OPTIONAL_TOOLS = ["tmux"] as const;

async function hasTool(runner: ProcessRunner, tool: string): Promise<boolean> {
  const res = await runOrFail(runner, { argv: ["which", tool], timeoutMs: 5_000 });
  return res.exitCode === 0;
}

/** Local process, PID/lock, tmux, and preflight runtime adapter for `shipwright daemon`. */
export class NodeDaemonRuntime implements DaemonRuntimePort {
  private readonly pidFile: string;
  private readonly lock: DaemonLock;
  private readonly shutdownFlag: string;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly stateDir: string,
    private readonly cwd: string,
    private readonly scriptDir: string,
    private readonly tmuxSocketName?: string,
  ) {
    this.pidFile = join(stateDir, "daemon.pid");
    this.lock = new DaemonLock(runner, stateDir);
    this.shutdownFlag = join(stateDir, "daemon.shutdown");
  }

  currentPid(): number {
    return process.pid;
  }

  async readPid(): Promise<number | null> {
    // After a crash the file is still there, and its id may belong to another program by now.
    if (!existsSync(this.pidFile) || (await this.lock.isStale())) return null;
    const raw = readFileSync(this.pidFile, "utf8").trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  }

  async writePid(pid: number): Promise<Result<void, AdapterError>> {
    try {
      mkdirSync(this.stateDir, { recursive: true });
      writeFileSync(this.pidFile, `${pid}\n`, "utf8");
      return ok(undefined);
    } catch (e) {
      return err({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
    }
  }

  async removePid(): Promise<void> {
    try {
      if (existsSync(this.pidFile)) unlinkSync(this.pidFile);
    } catch {
      // best effort cleanup
    }
  }

  async isPidAlive(pid: number): Promise<boolean> {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    // A process that ended keeps its number until its parent asks: a busy tmux can take long.
    const ps = await runOrFail(this.runner, {
      argv: ["ps", "-o", "stat=", "-p", String(pid)],
      timeoutMs: 5_000,
    });
    return !ps.stdout.trim().startsWith("Z");
  }

  /** Two daemons in one checkout would both start its issues, whatever each calls its queue. */
  private async checkoutLock(): Promise<DaemonLock | null> {
    const argv = ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"];
    const found = await runOrFail(this.runner, { argv, cwd: this.cwd, timeoutMs: 5_000 });
    const dir = found.stdout.trim();
    if (found.exitCode !== 0 || !isAbsolute(dir)) return null;
    return new DaemonLock(this.runner, join(dir, "shipwright"));
  }

  async acquireStartLock(): Promise<Result<() => void, AdapterError>> {
    const refuse = (message: string) => err({ kind: "failed" as const, message });
    const release = await this.lock.acquire();
    if (!release) return refuse("Another daemon start is already in progress");
    const checkout = await this.checkoutLock();
    if (!checkout) return ok(release);
    const leave = await checkout.acquire();
    if (!leave) {
      release();
      return refuse("Another daemon already works in this checkout");
    }
    return ok(() => {
      leave();
      release();
    });
  }

  async hasShutdownFlag(): Promise<boolean> {
    return existsSync(this.shutdownFlag);
  }

  async touchShutdownFlag(): Promise<void> {
    mkdirSync(this.stateDir, { recursive: true });
    writeFileSync(this.shutdownFlag, `${Date.now()}\n`, "utf8");
  }

  async removeShutdownFlag(): Promise<void> {
    try {
      if (existsSync(this.shutdownFlag)) unlinkSync(this.shutdownFlag);
    } catch {
      // ignore
    }
  }

  async signalProcessTree(pid: number, signal: "SIGTERM" | "SIGKILL"): Promise<void> {
    await runOrFail(this.runner, {
      argv: ["pkill", `-${signal === "SIGKILL" ? "KILL" : "TERM"}`, "-P", String(pid)],
      timeoutMs: 5_000,
    });
    try {
      process.kill(pid, signal);
    } catch {
      // process may already have exited
    }
  }

  async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  async preflight(baseBranch: string, checkGithub: boolean): Promise<PreflightReport> {
    const required = await Promise.all(
      REQUIRED_TOOLS.map(async (tool) => ({ tool, ok: await hasTool(this.runner, tool) })),
    );
    const optional = await Promise.all(
      OPTIONAL_TOOLS.map(async (tool) => ({ tool, ok: await hasTool(this.runner, tool) })),
    );
    const inGit = await runOrFail(this.runner, {
      argv: ["git", "rev-parse", "--is-inside-work-tree"],
      cwd: this.cwd,
      timeoutMs: 5_000,
    });
    const branch = await runOrFail(this.runner, {
      argv: ["git", "rev-parse", "--verify", baseBranch],
      cwd: this.cwd,
      timeoutMs: 5_000,
    });
    const ghAuth = checkGithub
      ? (await runOrFail(this.runner, { argv: ["gh", "auth", "status"], timeoutMs: 10_000 }))
          .exitCode === 0
      : true;
    return {
      required,
      optional,
      insideGitRepo: inGit.exitCode === 0,
      baseBranchExists: branch.exitCode === 0,
      ghAuthenticated: ghAuth,
    };
  }

  async checkAuth(
    checkGithub: boolean,
  ): Promise<{ readonly ghOk: boolean; readonly claudeOk: boolean }> {
    const ghOk = checkGithub
      ? (await runOrFail(this.runner, { argv: ["gh", "auth", "status"], timeoutMs: 10_000 }))
          .exitCode === 0
      : true;
    const claudeOk = await hasTool(this.runner, "claude");
    return { ghOk, claudeOk };
  }

  private tmuxPrefix(): string[] {
    return this.tmuxSocketName ? ["tmux", "-L", this.tmuxSocketName] : ["tmux"];
  }

  async launchDetachedTmux(
    sessionName: string,
    args: readonly string[],
  ): Promise<Result<void, AdapterError>> {
    const swBin = join(this.scriptDir, "sw");
    const argv = [...this.tmuxPrefix(), "new-session", "-d", "-s", sessionName, swBin, ...args];
    const res = await runOrFail(this.runner, { argv, cwd: this.cwd, timeoutMs: 10_000 });
    return res.exitCode === 0
      ? ok(undefined)
      : err({ kind: "failed", message: res.stderr.trim() || "Failed to launch tmux session" });
  }

  async killTmuxSession(sessionName: string): Promise<void> {
    await runOrFail(this.runner, {
      argv: [...this.tmuxPrefix(), "kill-session", "-t", `=${sessionName}`],
      timeoutMs: 5_000,
    });
  }

  async systemResources(): Promise<SystemResources> {
    return {
      cpuCores: Math.max(1, cpus().length),
      loadAvg1m: loadavg()[0] ?? 0,
      availMemGb: Math.max(1, Math.floor(freemem() / 1024 ** 3)),
    };
  }
}
