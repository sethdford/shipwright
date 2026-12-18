/** OS adapter for `shipwright launchd` (macOS launchctl + Linux systemd user services). */
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  detectSupervisorOs,
  type SupervisorOs,
  type SupervisorPort,
  type SupervisorServicePaths,
} from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { withStateLease } from "../state/state-lease";

const LAUNCHD_EVENTS_RUN_ID = "launchd-events";

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findInPath(name: string, pathEnv: string | undefined): string | null {
  for (const dir of (pathEnv ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function resolveReal(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

function toStringEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export class OsSupervisorPort implements SupervisorPort {
  private readonly home: string;
  private readonly childEnv: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly repoRoot: string,
  ) {
    this.home = resolvePaths(env).home;
    this.childEnv = toStringEnv(env);
  }

  detectOs(): { readonly os: SupervisorOs; readonly rawOs: string } {
    const rawOs = this.env.OSTYPE?.trim() || process.platform;
    return { os: detectSupervisorOs(this.env.OSTYPE, process.platform), rawOs };
  }

  paths(): SupervisorServicePaths {
    return {
      home: this.home,
      repoDir: this.repoRoot,
      plistDir: join(this.home, "Library", "LaunchAgents"),
      systemdUserDir: join(this.home, ".config", "systemd", "user"),
      logDir: join(this.home, ".shipwright", "logs"),
      teamConfigPath: join(this.home, ".shipwright", "team-config.json"),
    };
  }

  async resolveSwBinary(): Promise<string | null> {
    const scriptDir = this.env.SCRIPT_DIR?.trim();
    if (scriptDir) {
      const fromScriptDir = join(scriptDir, "sw");
      if (isExecutable(fromScriptDir)) return resolveReal(fromScriptDir);
      const fromPath = findInPath("sw", this.env.PATH);
      return fromPath ? resolveReal(fromPath) : null;
    }
    const fromPath = findInPath("sw", this.env.PATH);
    if (fromPath) return resolveReal(fromPath);
    const repoSw = join(this.repoRoot, "scripts", "sw");
    return isExecutable(repoSw) ? resolveReal(repoSw) : null;
  }

  async resolveBunBinary(): Promise<string> {
    return findInPath("bun", this.env.PATH) ?? "bun";
  }

  fileExists(path: string): boolean {
    return existsSync(path);
  }

  ensureDir(path: string): void {
    mkdirSync(path, { recursive: true });
  }

  writeServiceFile(path: string, content: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, "utf8");
    chmodSync(path, 0o644);
  }

  removeFile(path: string): void {
    rmSync(path, { force: true });
  }

  async launchctlLoad(plistPath: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["launchctl", "load", plistPath],
      env: this.childEnv,
    });
    return res.exitCode === 0;
  }

  async launchctlUnload(plistPath: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["launchctl", "unload", plistPath],
      env: this.childEnv,
    });
    return res.exitCode === 0;
  }

  async launchctlList(): Promise<string> {
    const res = await this.runner.run({ argv: ["launchctl", "list"], env: this.childEnv });
    return res.exitCode === 0 ? res.stdout : "";
  }

  async systemctlUser(args: readonly string[]): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["systemctl", "--user", ...args],
      env: this.childEnv,
    });
    return res.exitCode === 0;
  }

  async hasJournalctl(): Promise<boolean> {
    return findInPath("journalctl", this.env.PATH) !== null;
  }

  async recentJournalLines(service: string, lines: number): Promise<readonly string[]> {
    const res = await this.runner.run({
      argv: ["journalctl", "--user", "-u", service, "-n", String(lines), "--no-pager"],
      env: this.childEnv,
    });
    if (res.exitCode !== 0 || !res.stdout) return [];
    return res.stdout.trimEnd().split("\n").slice(-lines);
  }

  async tailJournal(service: string): Promise<number> {
    const res = await this.runner.run({
      argv: ["journalctl", "--user", "-u", service, "-f", "--no-pager"],
      env: this.childEnv,
    });
    return res.exitCode;
  }

  tailFileLines(path: string, lines: number): readonly string[] {
    try {
      const content = readFileSync(path, "utf8").trimEnd();
      return content ? content.split("\n").slice(-lines) : [];
    } catch {
      return [];
    }
  }

  async recordEvent(type: string, details: Readonly<Record<string, string>>): Promise<void> {
    await withStateLease(this.durability, LAUNCHD_EVENTS_RUN_ID, async (fence) => {
      const r = await this.durability.journal.append(fence, {
        type,
        at: new Date().toISOString(),
        data: details,
      });
      return r.ok ? ok(undefined) : err({ kind: "failed", message: r.error.message });
    });
  }
}

export function buildSupervisorPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  runner: ProcessRunner,
  repoRoot: string,
): SupervisorPort {
  return new OsSupervisorPort(runner, durability, env, repoRoot);
}
