/** Tmux/FS adapter for `shipwright fleet` (multi-repo daemon orchestration). */

import {
  appendFileSync,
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
import {
  FLEET_STATE_FILE,
  type FleetDaemonSnapshot,
  type FleetMachineSummary,
  type FleetPort,
} from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import type { RunEvent } from "../../shared/kernel/run-history";
import { lessonRepo } from "../delivery/run-lessons";
import { resolvePaths } from "../paths";
import { childEnv as envForChild, findInPath } from "../process/child-env";
import { RunHistoryReader } from "../state/run-history-reader";
import { withStateLease } from "../state/state-lease";

/** `daemon stop` gives the daemon 30 s to end its jobs, and then makes it. */
const STOP_MS = 60_000;
const FLEET_EVENTS_RUN_ID = "fleet-events";
const MACHINES_NAME = "machines" + ".json";
const HEALTH_NAME = "machine-health" + ".json";
const EVENTS_NAME = "events" + ".jsonl";

export class TmuxFleetPort implements FleetPort {
  private readonly home: string;
  private readonly shipwrightDir: string;
  private readonly eventsFile: string;
  private readonly history: RunHistoryReader;
  private readonly childEnv: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly getCwd: () => string,
    private readonly repoRoot: string,
    private readonly settleMs = 2_000,
  ) {
    this.home = resolvePaths(env).home;
    this.shipwrightDir = join(this.home, ".shipwright");
    this.eventsFile = env.EVENTS_FILE?.trim() || join(this.shipwrightDir, EVENTS_NAME);
    this.childEnv = envForChild(env);
    this.history = RunHistoryReader.fromEnv(env);
  }

  private resolve(filePath: string): string {
    return isAbsolute(filePath) ? filePath : join(this.getCwd(), filePath);
  }

  cwd(): string {
    return this.getCwd();
  }

  fleetStatePath(): string {
    return join(this.shipwrightDir, FLEET_STATE_FILE);
  }

  runEvents(): Promise<readonly RunEvent[]> {
    return this.history.events();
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

  repoName(dirPath: string): Promise<string> {
    return lessonRepo(this.runner, this.resolve(dirPath));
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

  // tmux takes a name for the start of one, unless `=` stands before it: `api` is also `api-gateway`.
  async tmuxHasSession(sessionName: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["tmux", "has-session", "-t", `=${sessionName}`],
      env: this.childEnv,
      timeoutMs: 5000,
    });
    return res.exitCode === 0;
  }

  private shipwright(): string {
    return findInPath("shipwright", this.env.PATH) ?? join(this.repoRoot, "scripts", "sw");
  }

  async tmuxStartDaemonSession(
    sessionName: string,
    repoPath: string,
    daemonConfigPath: string,
    repo: string,
  ): Promise<void> {
    // The daemon starts inside the repository and refuses a missing config: a path that counts
    // from our folder would not be found from there.
    const config = this.resolve(daemonConfigPath);
    await this.runner.run({
      argv: [
        "tmux",
        "new-session",
        "-d",
        "-s",
        sessionName,
        ...["-c", repoPath, this.shipwright(), "daemon", "start", "--config", config],
        ...["--repo", repo],
      ],
      env: this.childEnv,
      timeoutMs: 10_000,
    });
  }

  async settle(): Promise<void> {
    await Bun.sleep(this.settleMs);
  }

  async stopDaemonSession(sessionName: string, repoPath: string, repo?: string): Promise<void> {
    if (repo) {
      const argv = [this.shipwright(), "daemon", "stop", "--repo", repo];
      await this.runner.run({ argv, cwd: repoPath, env: this.childEnv, timeoutMs: STOP_MS });
    }
    await this.runner.run({
      argv: ["tmux", "kill-session", "-t", `=${sessionName}`],
      env: this.childEnv,
      timeoutMs: 5000,
    });
  }

  async readDaemonSnapshot(repo?: string): Promise<FleetDaemonSnapshot> {
    const { startedAt, lastPoll, active, ended } = await this.history.daemon(repo);
    if (startedAt === null) return { active: "-", queued: "-", done: "-", lastPoll: "-" };
    return {
      active: String(active.length),
      queued: String((await this.history.queuedIssues(repo)).length),
      done: String(ended.filter(({ event }) => event.result === "success").length),
      lastPoll: lastPoll?.slice(11, 19) ?? "-",
    };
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
