import { join } from "node:path";
import type { FleetPorts, FleetTmuxPort } from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { runOrFail } from "../process/run-or-fail";
import { FsOrchestrationStore } from "./fs-text-store";

class ProcessFleetTmux implements FleetTmuxPort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly socketName?: string,
  ) {}

  private prefix(): string[] {
    return this.socketName ? ["tmux", "-L", this.socketName] : ["tmux"];
  }

  async hasTmux(): Promise<boolean> {
    const res = await runOrFail(this.runner, { argv: ["which", "tmux"], timeoutMs: 5_000 });
    return res.exitCode === 0;
  }

  async hasSession(sessionName: string): Promise<boolean> {
    const res = await runOrFail(this.runner, {
      argv: [...this.prefix(), "has-session", "-t", sessionName],
      timeoutMs: 5_000,
    });
    return res.exitCode === 0;
  }

  async newSession(sessionName: string, command: string): Promise<Result<void, AdapterError>> {
    const res = await runOrFail(this.runner, {
      argv: [...this.prefix(), "new-session", "-d", "-s", sessionName, command],
      timeoutMs: 10_000,
    });
    return res.exitCode === 0
      ? ok(undefined)
      : err({ kind: "failed", message: res.stderr.trim() || "tmux new-session failed" });
  }

  async sendInterrupt(sessionName: string): Promise<void> {
    await runOrFail(this.runner, {
      argv: [...this.prefix(), "send-keys", "-t", sessionName, "C-c"],
      timeoutMs: 5_000,
    });
  }

  async killSession(sessionName: string): Promise<void> {
    await runOrFail(this.runner, {
      argv: [...this.prefix(), "kill-session", "-t", sessionName],
      timeoutMs: 5_000,
    });
  }
}

export function buildFleetPorts(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  repoRoot: string,
  durability: Durability,
  version: string,
): FleetPorts {
  const paths = resolvePaths(env);
  const legacyDir = join(paths.home, ".shipwright");
  const scriptDir = join(repoRoot, "scripts");
  const runner = new BunProcessRunner();
  return {
    durability,
    fs: new FsOrchestrationStore(paths.home),
    tmux: new ProcessFleetTmux(runner, env.SHIPWRIGHT_TMUX_SOCKET || undefined),
    runDiscover: async (args) => {
      const res = await runOrFail(runner, {
        argv: ["bash", join(scriptDir, "sw-fleet-discover.sh"), ...args],
        cwd,
        timeoutMs: 120_000,
      });
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      return res.exitCode;
    },
    now: () => Date.now(),
    cwd,
    fleetDir: legacyDir,
    eventsPath: env.EVENTS_FILE || join(legacyDir, "events.jsonl"),
    scriptDir,
    version,
  };
}
