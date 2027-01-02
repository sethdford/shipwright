import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { loadDaemonConfig } from "./daemon-control";
import { appendDaemonEvent, daemonSession } from "./daemon-journal";
import { runLoop, workOfOneRepo } from "./daemon-loop";
import { orgProblem, workOfOrg } from "./daemon-org";

export interface DaemonStartOptions {
  readonly configPath?: string;
  readonly detach: boolean;
  readonly noGithub: boolean;
  readonly once?: boolean;
  readonly onLog?: (line: string) => void;
}

export interface DaemonStartResult {
  readonly mode: "detached" | "stopped";
  readonly cycles: number;
  readonly reaped: number;
}

function validatePreflight(
  preflight: Awaited<ReturnType<DaemonPorts["runtime"]["preflight"]>>,
  noGithub: boolean,
  { watchMode }: DaemonConfig,
): string | null {
  const missing = preflight.required.filter((t) => !t.ok).map((t) => t.tool);
  if (missing.length > 0) return `Missing required tools: ${missing.join(", ")}`;
  // The daemon of an organization makes its own clones, wherever it is started.
  if (watchMode === "repo" && !preflight.insideGitRepo) return "Not inside a git repository";
  if (!noGithub && !preflight.ghAuthenticated) {
    return "GitHub CLI not authenticated (run: gh auth login)";
  }
  return null;
}

async function startForeground(
  ports: DaemonPorts,
  config: DaemonConfig,
  opts: DaemonStartOptions,
): Promise<Result<DaemonStartResult, AdapterError>> {
  const lock = await ports.runtime.acquireStartLock();
  if (!lock.ok) return lock;
  try {
    await ports.runtime.removeShutdownFlag();
    const pidWrote = await ports.runtime.writePid(ports.runtime.currentPid());
    if (!pidWrote.ok) return pidWrote;
    await appendDaemonEvent(ports, "daemon.started", new Date(ports.now()).toISOString(), {
      pid: ports.runtime.currentPid(),
      watch_label: config.watchLabel,
      max_parallel: config.maxParallel,
      ...(config.watchMode === "org" ? { org: config.org } : {}),
    });
    const work = config.watchMode === "org" ? workOfOrg : workOfOneRepo;
    const outcome = await runLoop(ports, work(ports, config, opts), opts);
    return ok({ mode: "stopped", ...outcome });
  } finally {
    lock.value();
  }
}

/** A detached daemon says nothing here, so its PID file tells whether it came up. */
async function untilItRuns(ports: DaemonPorts): Promise<Result<DaemonStartResult, AdapterError>> {
  for (let i = 0; i < 40; i++) {
    const pid = await ports.runtime.readPid();
    if (pid !== null && (await ports.runtime.isPidAlive(pid))) {
      return ok({ mode: "detached", cycles: 0, reaped: 0 });
    }
    await ports.runtime.sleep(250);
  }
  const message = "The daemon did not come up. To see why, start it without --detach";
  return err({ kind: "failed", message });
}

async function startDetached(
  ports: DaemonPorts,
  opts: DaemonStartOptions,
): Promise<Result<DaemonStartResult, AdapterError>> {
  const args = ["daemon", "start", ...(opts.noGithub ? ["--no-github"] : [])];
  if (opts.configPath) args.push("--config", opts.configPath);
  if (ports.repo) args.push("--repo", ports.repo);
  const launched = await ports.runtime.launchDetachedTmux(daemonSession(ports), args);
  return launched.ok ? untilItRuns(ports) : launched;
}

/** `shipwright daemon start`: preflight, single-instance lock, detach or durable worker loop. */
export async function runDaemonStart(
  ports: DaemonPorts,
  opts: DaemonStartOptions,
): Promise<Result<DaemonStartResult, AdapterError>> {
  if (ports.testMode) {
    return err({
      kind: "failed",
      message: "Refusing to start daemon while SHIPWRIGHT_TEST_MODE=1",
    });
  }
  const loaded = await loadDaemonConfig(ports, opts.configPath);
  if (!loaded.ok) return loaded;
  if (opts.configPath && !loaded.value.found) {
    return err({ kind: "not_found", message: `Daemon config not found: ${opts.configPath}` });
  }
  const config = loaded.value.config;
  const wrong = config.watchMode === "org" ? orgProblem(ports, config, opts) : null;
  if (wrong) return err({ kind: "failed", message: wrong });

  const existingPid = await ports.runtime.readPid();
  if (existingPid !== null && (await ports.runtime.isPidAlive(existingPid))) {
    return err({ kind: "failed", message: `Daemon already running (PID: ${existingPid})` });
  }
  const preflight = await ports.runtime.preflight(config.baseBranch, !opts.noGithub);
  const pfErr = validatePreflight(preflight, opts.noGithub, config);
  if (pfErr) return err({ kind: "failed", message: pfErr });

  return opts.detach ? startDetached(ports, opts) : startForeground(ports, config, opts);
}
