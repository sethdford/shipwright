/** SSH/FS adapter for `shipwright remote` (atomic machine registry + remote health/deploy). */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  isLocalhost,
  type MachineEntry,
  type RemoteDeployResult,
  type RemotePort,
} from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { RunHistoryReader } from "../state/run-history-reader";
import { withStateLease } from "../state/state-lease";

const REMOTE_EVENTS_RUN_ID = "remote-events";
const MACHINES_FILE_NAME = "machines" + ".json";
const SSH_OPTS = [
  "-o",
  "ConnectTimeout=5",
  "-o",
  "BatchMode=yes",
  "-o",
  "StrictHostKeyChecking=accept-new",
];

const REMOTE_HEALTH_SCRIPT = [
  'daemon_pid=""; hb_count=0',
  'if [ -f "$HOME/.shipwright/daemon.pid" ]; then p=$(cat "$HOME/.shipwright/daemon.pid" 2>/dev/null || true); if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then daemon_pid="$p"; fi; fi',
  'if [ -d "$HOME/.shipwright/heartbeats" ]; then hb_count=$(ls -1 "$HOME/.shipwright/heartbeats/" 2>/dev/null | wc -l | tr -d " "); fi',
  `echo "\${daemon_pid:-none}|\${hb_count}"`,
].join("\n");

/** The number of running jobs in what the machine's own `shipwright status --json` printed. */
function runningJobs(status: string): number {
  try {
    const told = JSON.parse(status) as { daemon?: { active_jobs?: unknown } | null };
    const jobs = told.daemon?.active_jobs;
    return Array.isArray(jobs) ? jobs.length : 0;
  } catch {
    return 0; // An older or missing shipwright there: the machine is still reachable.
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function toStringEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function sshTarget(host: string, sshUser: string | null): string {
  return sshUser ? `${sshUser}@${host}` : host;
}

export class SshRemotePort implements RemotePort {
  private readonly home: string;
  private readonly shipwrightDir: string;
  private readonly childEnv: Readonly<Record<string, string>>;
  private readonly history: RunHistoryReader;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    env: Readonly<Record<string, string | undefined>>,
    private readonly repoRoot: string,
  ) {
    this.home = resolvePaths(env).home;
    this.shipwrightDir = join(this.home, ".shipwright");
    this.childEnv = toStringEnv(env);
    this.history = RunHistoryReader.fromEnv(env);
  }

  machinesFilePath(): string {
    return join(this.shipwrightDir, MACHINES_FILE_NAME);
  }

  readMachinesRaw(): string | null {
    const file = this.machinesFilePath();
    if (!existsSync(file)) return null;
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  }

  writeMachinesRaw(serializedText: string): void {
    mkdirSync(this.shipwrightDir, { recursive: true });
    const target = this.machinesFilePath();
    const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, serializedText, "utf8");
    renameSync(tmp, target);
  }

  localFileExists(path: string): boolean {
    return existsSync(path);
  }

  async sshCheckConnectivity(host: string, sshUser: string | null): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["ssh", ...SSH_OPTS, sshTarget(host, sshUser), "echo ok"],
      env: this.childEnv,
      timeoutMs: 10_000,
    });
    return res.exitCode === 0;
  }

  async sshCheckShipwright(
    host: string,
    sshUser: string | null,
    swPath: string,
  ): Promise<"found" | "missing" | "error"> {
    const script = shellQuote(`${swPath}/scripts/sw`);
    const cmd = `test -f ${script} && echo found || echo missing`;
    const res = await this.runner.run({
      argv: ["ssh", ...SSH_OPTS, sshTarget(host, sshUser), cmd],
      env: this.childEnv,
      timeoutMs: 10_000,
    });
    const out = res.stdout.trim();
    if (out === "found") return "found";
    if (out === "missing") return "missing";
    return "error";
  }

  async stopDaemonOnMachine(machine: MachineEntry): Promise<boolean> {
    if (isLocalhost(machine.host)) {
      const res = await this.runner.run({
        argv: ["./scripts/sw", "daemon", "stop"],
        cwd: machine.shipwright_path,
        env: this.childEnv,
        timeoutMs: 10_000,
      });
      return res.exitCode === 0;
    }
    const cmd = `cd ${shellQuote(machine.shipwright_path)} && ./scripts/sw daemon stop 2>/dev/null || true`;
    const res = await this.runner.run({
      argv: ["ssh", ...SSH_OPTS, sshTarget(machine.host, machine.ssh_user), cmd],
      env: this.childEnv,
      timeoutMs: 10_000,
    });
    return res.exitCode === 0;
  }

  private async probeLocalHealth(): Promise<string> {
    let daemonPid = "none";
    const pidFile = join(this.shipwrightDir, "daemon.pid");
    if (existsSync(pidFile)) {
      const raw = readFileSync(pidFile, "utf8").trim();
      if (/^\d+$/.test(raw)) {
        try {
          process.kill(Number(raw), 0);
          daemonPid = raw;
        } catch {
          // stale pid
        }
      }
    }
    const hbDir = join(this.shipwrightDir, "heartbeats");
    const hbCount = existsSync(hbDir) ? readdirSync(hbDir).length : 0;
    const active = (await this.history.daemon()).active.length;
    return `${daemonPid}|${hbCount}|${active}`;
  }

  async probeMachineHealth(machine: MachineEntry): Promise<string> {
    if (isLocalhost(machine.host)) return this.probeLocalHealth();
    const sw = shellQuote(`${machine.shipwright_path}/scripts/sw`);
    const res = await this.runner.run({
      argv: [
        "ssh",
        ...SSH_OPTS,
        sshTarget(machine.host, machine.ssh_user),
        `${REMOTE_HEALTH_SCRIPT}\n${sw} status --json 2>/dev/null || true`,
      ],
      env: this.childEnv,
      timeoutMs: 10_000,
    });
    const [health = "", ...status] = res.stdout.trim().split("\n");
    if (res.exitCode !== 0 || !health) return "error|0|0";
    return `${health}|${runningJobs(status.join("\n"))}`;
  }

  private sshExec(target: string, remoteCmd: string, timeoutMs = 15_000) {
    return this.runner.run({
      argv: ["ssh", ...SSH_OPTS, target, remoteCmd],
      env: this.childEnv,
      timeoutMs,
    });
  }

  private async rsyncToRemote(target: string, remotePath: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: [
        "rsync",
        "-avz",
        "--delete",
        "--include=scripts/***",
        "--include=templates/***",
        "--include=tmux/***",
        "--include=install.sh",
        "--include=package.json",
        "--exclude=*",
        "-e",
        `ssh ${SSH_OPTS.join(" ")}`,
        `${this.repoRoot}/`,
        `${target}:${remotePath}/`,
      ],
      env: this.childEnv,
      timeoutMs: 60_000,
    });
    return res.exitCode === 0;
  }

  async deployToRemote(machine: MachineEntry): Promise<RemoteDeployResult> {
    const target = sshTarget(machine.host, machine.ssh_user);
    const mkdirRes = await this.sshExec(target, `mkdir -p ${shellQuote(machine.shipwright_path)}`);
    if (mkdirRes.exitCode !== 0) {
      return { ok: false, failedStep: "mkdir", installWarn: false, verifiedVersion: null };
    }
    if (!(await this.rsyncToRemote(target, machine.shipwright_path))) {
      return { ok: false, failedStep: "rsync", installWarn: false, verifiedVersion: null };
    }
    const installRes = await this.sshExec(
      target,
      `cd ${shellQuote(machine.shipwright_path)} && bash install.sh --non-interactive`,
      60_000,
    );
    const swExec = shellQuote(`${machine.shipwright_path}/scripts/sw`);
    const verifyRes = await this.sshExec(
      target,
      `test -x ${swExec} && ${swExec} --version 2>/dev/null || echo verify-failed`,
    );
    const ver = verifyRes.stdout.trim();
    return {
      ok: true,
      installWarn: installRes.exitCode !== 0,
      verifiedVersion: ver && ver !== "verify-failed" ? ver : null,
    };
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  nowDisplay(): string {
    return new Date().toISOString().slice(0, 19).replace("T", " ");
  }

  async recordEvent(type: string, details: Readonly<Record<string, string>>): Promise<void> {
    await withStateLease(this.durability, REMOTE_EVENTS_RUN_ID, async (fence) => {
      const r = await this.durability.journal.append(fence, {
        type,
        at: new Date().toISOString(),
        data: details,
      });
      return r.ok ? ok(undefined) : err({ kind: "failed", message: r.error.message });
    });
  }
}

export function buildRemotePort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  runner: ProcessRunner,
  repoRoot: string,
): RemotePort {
  return new SshRemotePort(runner, durability, env, repoRoot);
}
