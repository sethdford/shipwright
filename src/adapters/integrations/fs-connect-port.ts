/** OS/FS adapter for `shipwright connect` (PID management, team config, detached heartbeat). */

import { spawn } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type ConnectPaths,
  type ConnectPort,
  type ConnectWork,
  parseTeamConfig,
  type TeamConfig,
} from "../../contexts/integrations";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { daemonHistory, summarizeRuns } from "../../shared/kernel/run-summary";
import { daemonPidFile } from "../orchestration/daemon-worktree";
import { resolvePaths } from "../paths";
import { childEnv as envForChild } from "../process/child-env";
import { RunHistoryReader } from "../state/run-history-reader";
import { withStateLease } from "../state/state-lease";
import {
  curlSendDisconnect,
  curlSendHeartbeat,
  curlVerifyInvite,
  readOptionalFile,
} from "./connect-http";

const CONNECT_EVENTS_RUN_ID = "connect-events";
const TEAM_CONFIG_NAME = "team-config" + ".json";

export class FsConnectPort implements ConnectPort {
  private readonly home: string;
  private readonly shipwrightDir: string;
  private readonly childEnv: Readonly<Record<string, string>>;
  private readonly history: RunHistoryReader;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly repoRoot: string,
  ) {
    this.home = resolvePaths(env).home;
    this.shipwrightDir = join(this.home, ".shipwright");
    this.childEnv = envForChild(env);
    this.history = RunHistoryReader.fromEnv(env);
  }

  paths(): ConnectPaths {
    return {
      shipwrightDir: this.shipwrightDir,
      pidFile: join(this.shipwrightDir, "connect.pid"),
      teamConfigFile: join(this.shipwrightDir, TEAM_CONFIG_NAME),
      connectLog: join(this.shipwrightDir, "connect.log"),
      daemonPidFile: daemonPidFile(this.shipwrightDir),
    };
  }

  ensureShipwrightDir(): void {
    mkdirSync(this.shipwrightDir, { recursive: true });
  }

  readPidFile(filePath: string): number | null {
    const raw = readOptionalFile(filePath)?.trim();
    if (!raw || !/^\d+$/.test(raw)) return null;
    return Number(raw);
  }

  writePidFile(pid: number): void {
    this.ensureShipwrightDir();
    const tmp = join(this.shipwrightDir, `.connect-pid.${process.pid}.${Date.now()}`);
    writeFileSync(tmp, `${pid}\n`, "utf8");
    renameSync(tmp, this.paths().pidFile);
  }

  removePidFile(): void {
    rmSync(this.paths().pidFile, { force: true });
  }

  isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  async stopProcess(pid: number): Promise<void> {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
    for (let i = 0; i < 25; i++) {
      if (!this.isProcessAlive(pid)) return;
      await this.sleep(200);
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already exited
    }
  }

  async processStartTime(pid: number): Promise<string | null> {
    const res = await this.runner.run({
      argv: ["ps", "-o", "lstart=", "-p", String(pid)],
      env: this.childEnv,
      timeoutMs: 3000,
    });
    const out = res.stdout.trim();
    return res.exitCode === 0 && out ? out : null;
  }

  readTeamConfig(): TeamConfig | null {
    const raw = readOptionalFile(this.paths().teamConfigFile);
    return raw ? parseTeamConfig(raw) : null;
  }

  saveTeamConfig(serializedText: string): void {
    this.ensureShipwrightDir();
    const tmp = join(this.shipwrightDir, `.team-config.${process.pid}.${Date.now()}`);
    writeFileSync(tmp, serializedText, { encoding: "utf8", mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.paths().teamConfigFile);
  }

  async readWork(): Promise<ConnectWork> {
    const events = await this.history.events();
    const stages = new Map(summarizeRuns(events).map((run) => [run.issue, run.lastStage]));
    const activeJobs = daemonHistory(events).active.map(({ issue, title }) => ({
      issue,
      title,
      stage: stages.get(String(issue)) ?? "",
    }));
    return { activeJobs, queued: await this.history.queuedIssues(), events };
  }

  readDefaultDashboardPort(): number {
    const raw = readOptionalFile(join(this.shipwrightDir, "config" + ".json"));
    if (!raw) return 8767;
    try {
      const parsed = JSON.parse(raw) as { dashboard?: { port?: unknown } };
      const port = Number(parsed.dashboard?.port);
      return Number.isInteger(port) && port > 0 ? port : 8767;
    } catch {
      return 8767;
    }
  }

  async resolveGitUserName(): Promise<string | null> {
    const res = await this.runner.run({
      argv: ["git", "config", "user.name"],
      env: this.childEnv,
      timeoutMs: 3000,
    });
    const out = res.stdout.trim();
    return res.exitCode === 0 && out ? out : null;
  }

  async resolveShortHostname(): Promise<string> {
    const res = await this.runner.run({
      argv: ["hostname", "-s"],
      env: this.childEnv,
      timeoutMs: 3000,
    });
    return res.exitCode === 0 && res.stdout.trim() ? res.stdout.trim() : "unknown";
  }

  async resolveFullHostname(): Promise<string> {
    const res = await this.runner.run({
      argv: ["hostname"],
      env: this.childEnv,
      timeoutMs: 3000,
    });
    return res.exitCode === 0 && res.stdout.trim() ? res.stdout.trim() : "unknown";
  }

  async resolvePlatform(): Promise<string> {
    const res = await this.runner.run({
      argv: ["uname", "-s"],
      env: this.childEnv,
      timeoutMs: 3000,
    });
    const raw = res.exitCode === 0 && res.stdout.trim() ? res.stdout.trim() : process.platform;
    return raw.toLowerCase();
  }

  readTokenFromFile(filePath: string): string | null {
    const raw = readOptionalFile(filePath);
    return raw !== null ? (raw.split("\n")[0] ?? "") : null;
  }

  async readTokenFromStdin(): Promise<string | null> {
    if (process.stdin.isTTY) return null;
    try {
      const text = await new Response(Bun.stdin.stream()).text();
      return text.split("\n")[0] ?? "";
    } catch {
      return null;
    }
  }

  verifyInvite(dashboardUrl: string, inviteToken: string): Promise<string> {
    return curlVerifyInvite(this.runner, this.childEnv, dashboardUrl, inviteToken);
  }

  sendHeartbeat(dashboardUrl: string, payloadJson: string): Promise<string> {
    return curlSendHeartbeat(this.runner, this.env, this.childEnv, dashboardUrl, payloadJson);
  }

  sendDisconnect(dashboardUrl: string, payloadJson: string): Promise<void> {
    return curlSendDisconnect(this.runner, this.env, this.childEnv, dashboardUrl, payloadJson);
  }

  async spawnHeartbeatWorker(
    dashboardUrl: string,
    developerId: string,
    machineName: string,
  ): Promise<number> {
    this.ensureShipwrightDir();
    const cliEntry = join(this.repoRoot, "src", "cli.ts");
    const logFd = openSync(this.paths().connectLog, "a");
    try {
      // In a session of its own: closing the terminal must not end it.
      const child = spawn(
        process.execPath,
        [
          cliEntry,
          "connect",
          "_heartbeat",
          "--url",
          dashboardUrl,
          "--developer",
          developerId,
          "--machine",
          machineName,
        ],
        { env: this.childEnv, detached: true, stdio: ["ignore", logFd, logFd] },
      );
      child.unref();
      if (child.pid === undefined) throw new Error("the heartbeat could not be started");
      return child.pid;
    } finally {
      closeSync(logFd);
    }
  }

  appendConnectLog(line: string): void {
    this.ensureShipwrightDir();
    appendFileSync(this.paths().connectLog, `${line}\n`, "utf8");
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  onShutdownSignal(handler: () => Promise<void>): void {
    const run = () => {
      void handler().finally(() => process.exit(0));
    };
    process.on("SIGTERM", run);
    process.on("SIGINT", run);
  }

  async recordEvent(type: string, details: Readonly<Record<string, string>>): Promise<void> {
    await withStateLease(this.durability, CONNECT_EVENTS_RUN_ID, async (fence) => {
      const r = await this.durability.journal.append(fence, {
        type,
        at: new Date().toISOString(),
        data: details,
      });
      return r.ok ? ok(undefined) : err({ kind: "failed", message: r.error.message });
    });
  }
}

export function buildConnectPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  runner: ProcessRunner,
  repoRoot: string,
): ConnectPort {
  return new FsConnectPort(runner, durability, env, repoRoot);
}
