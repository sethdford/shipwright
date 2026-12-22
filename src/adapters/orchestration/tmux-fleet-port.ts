/** Tmux/FS adapter for `shipwright fleet` (multi-repo daemon orchestration). */

import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type {
  FleetDaemonSnapshot,
  FleetMachineSummary,
  FleetPort,
} from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { withStateLease } from "../state/state-lease";

const FLEET_EVENTS_RUN_ID = "fleet-events";
const FLEET_STATE_NAME = "fleet-state" + ".json";
const DAEMON_STATE_NAME = "daemon-state" + ".json";
const MACHINES_NAME = "machines" + ".json";
const HEALTH_NAME = "machine-health" + ".json";
const EVENTS_NAME = "events" + ".jsonl";

function toStringEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function findInPath(name: string, pathEnv: string | undefined): string | null {
  for (const dir of (pathEnv ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export class TmuxFleetPort implements FleetPort {
  private readonly home: string;
  private readonly shipwrightDir: string;
  private readonly eventsFile: string;
  private readonly childEnv: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly getCwd: () => string,
    private readonly repoRoot: string,
  ) {
    this.home = resolvePaths(env).home;
    this.shipwrightDir = join(this.home, ".shipwright");
    this.eventsFile = env.EVENTS_FILE?.trim() || join(this.shipwrightDir, EVENTS_NAME);
    this.childEnv = toStringEnv(env);
  }

  private resolve(filePath: string): string {
    return isAbsolute(filePath) ? filePath : join(this.getCwd(), filePath);
  }

  cwd(): string {
    return this.getCwd();
  }

  fleetStatePath(): string {
    return join(this.shipwrightDir, FLEET_STATE_NAME);
  }

  eventsFilePath(): string {
    return this.eventsFile;
  }

  async hasTmux(): Promise<boolean> {
    return findInPath("tmux", this.env.PATH) !== null;
  }

  fileExists(filePath: string): boolean {
    try {
      return statSync(this.resolve(filePath)).isFile();
    } catch {
      return false;
    }
  }

  dirExists(dirPath: string): boolean {
    try {
      return statSync(this.resolve(dirPath)).isDirectory();
    } catch {
      return false;
    }
  }

  isGitRepo(dirPath: string): boolean {
    return this.dirExists(join(this.resolve(dirPath), ".git"));
  }

  readTextFile(filePath: string): string | null {
    const abs = this.resolve(filePath);
    try {
      return existsSync(abs) ? readFileSync(abs, "utf8") : null;
    } catch {
      return null;
    }
  }

  writeTextAtomic(filePath: string, content: string): void {
    const abs = this.resolve(filePath);
    mkdirSync(dirname(abs), { recursive: true });
    const tmp = `${abs}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, content, "utf8");
    renameSync(tmp, abs);
  }

  removeFile(filePath: string): void {
    rmSync(this.resolve(filePath), { force: true });
  }

  listSiblingGitRepos(cwdPath: string): readonly string[] {
    const parent = dirname(cwdPath);
    if (!existsSync(parent)) return [];
    const found: string[] = [];
    for (const entry of readdirSync(parent).sort(byCodeUnit)) {
      if (entry.startsWith(".")) continue;
      const full = join(parent, entry);
      if (this.dirExists(full) && this.isGitRepo(full)) found.push(full);
    }
    return found;
  }

  async tmuxHasSession(sessionName: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["tmux", "has-session", "-t", sessionName],
      env: this.childEnv,
      timeoutMs: 5000,
    });
    return res.exitCode === 0;
  }

  async tmuxStartDaemonSession(
    sessionName: string,
    repoPath: string,
    daemonConfigPath: string,
  ): Promise<void> {
    const swBin = findInPath("shipwright", this.env.PATH) ?? join(this.repoRoot, "scripts", "sw");
    await this.runner.run({
      argv: [
        "tmux",
        "new-session",
        "-d",
        "-s",
        sessionName,
        `cd '${repoPath}' && '${swBin}' daemon start --config '${daemonConfigPath}'`,
      ],
      env: this.childEnv,
      timeoutMs: 10_000,
    });
  }

  async tmuxStopSession(sessionName: string): Promise<void> {
    await this.runner.run({
      argv: ["tmux", "send-keys", "-t", sessionName, "C-c"],
      env: this.childEnv,
      timeoutMs: 5000,
    });
    await this.runner.run({
      argv: ["tmux", "kill-session", "-t", sessionName],
      env: this.childEnv,
      timeoutMs: 5000,
    });
  }

  stopBackgroundPid(pid: number): void {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already exited
    }
  }

  readDaemonSnapshot(): FleetDaemonSnapshot {
    const raw = this.readTextFile(join(this.shipwrightDir, DAEMON_STATE_NAME));
    if (!raw) return { active: "-", queued: "-", done: "-", lastPoll: "-" };
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const fmtCount = (v: unknown) => {
        if (Array.isArray(v)) return String(v.length);
        if (v !== undefined && v !== null) return String(v);
        return "0";
      };
      const lp =
        typeof obj.last_poll === "string" && obj.last_poll.length >= 19
          ? obj.last_poll.slice(11, 19)
          : "-";
      return {
        active: fmtCount(obj.active_jobs),
        queued: fmtCount(obj.queued),
        done: fmtCount(obj.completed),
        lastPoll: lp,
      };
    } catch {
      return { active: "-", queued: "-", done: "-", lastPoll: "-" };
    }
  }

  readMachineSummary(): FleetMachineSummary | null {
    const raw = this.readTextFile(join(this.shipwrightDir, MACHINES_NAME));
    if (!raw) return null;
    try {
      const m = JSON.parse(raw) as { machines?: unknown[] };
      const registered = Array.isArray(m.machines) ? m.machines.length : 0;
      if (registered === 0) return null;
      let online = 0;
      let offline = 0;
      const hRaw = this.readTextFile(join(this.shipwrightDir, HEALTH_NAME));
      if (hRaw) {
        const h = JSON.parse(hRaw) as Record<string, { status?: string }>;
        for (const v of Object.values(h)) {
          if (v?.status === "online") online++;
          else if (v?.status === "offline") offline++;
        }
      }
      return { registered, online, offline };
    } catch {
      return null;
    }
  }

  async runDiscover(args: readonly string[]) {
    const script = join(this.repoRoot, "scripts", "sw-fleet-discover.sh");
    const res = await this.runner.run({
      argv: ["bash", script, ...args],
      cwd: this.getCwd(),
      env: this.childEnv,
      timeoutMs: 60_000,
    });
    return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
  }

  async emitEventLine(
    type: string,
    fields: Readonly<Record<string, string | number>>,
    jsonlLine: string,
  ): Promise<void> {
    mkdirSync(dirname(this.eventsFile), { recursive: true });
    appendFileSync(this.eventsFile, jsonlLine, "utf8");
    await withStateLease(this.durability, FLEET_EVENTS_RUN_ID, async (fence) => {
      const r = await this.durability.journal.append(fence, {
        type,
        at: new Date().toISOString(),
        data: fields,
      });
      return r.ok ? ok(undefined) : err({ kind: "failed", message: r.error.message });
    });
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  nowEpoch(): number {
    return Math.floor(Date.now() / 1000);
  }
}

export function buildFleetPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  runner: ProcessRunner,
  getCwd: () => string,
  repoRoot: string,
): FleetPort {
  return new TmuxFleetPort(runner, durability, env, getCwd, repoRoot);
}
