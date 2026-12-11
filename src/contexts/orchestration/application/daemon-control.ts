import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { DaemonPorts } from "../daemon-ports";
import {
  type DaemonConfig,
  DEFAULT_CONFIG_PATH,
  DEFAULT_DAEMON_CONFIG,
  parseDaemonConfig,
  renderDefaultDaemonConfigJson,
} from "../domain/daemon-config";
import type {
  DaemonActiveJobView,
  DaemonCompletedJobView,
  DaemonStatusView,
} from "../domain/daemon-render";
import { DAEMON_CONTROL_STREAM, DAEMON_EVENTS_STREAM } from "./daemon-journal";

/** Loads `.claude/daemon-config.json` (or custom path), falling back to defaults if absent. */
export async function loadDaemonConfig(
  ports: DaemonPorts,
  configPath?: string,
): Promise<Result<{ readonly config: DaemonConfig; readonly found: boolean }, AdapterError>> {
  const raw = await ports.configStore.readConfig(configPath);
  if (!raw.ok) return raw;
  if (raw.value === null) return ok({ config: DEFAULT_DAEMON_CONFIG, found: false });
  const parsed = parseDaemonConfig(raw.value);
  if (!parsed.ok) return err({ kind: "failed", message: parsed.error });
  return ok({ config: parsed.value, found: true });
}

/** `shipwright daemon init`: writes default `.claude/daemon-config.json` (mode 0600). */
export async function runDaemonInit(
  ports: DaemonPorts,
  configPath = DEFAULT_CONFIG_PATH,
): Promise<
  Result<{ readonly path: string; readonly outcome: "created" | "exists" }, AdapterError>
> {
  const res = await ports.configStore.writeDefaultConfig(
    configPath,
    renderDefaultDaemonConfigJson(),
  );
  if (!res.ok) return res;
  return ok({ path: configPath, outcome: res.value });
}

interface JournalSnapshot {
  readonly hasState: boolean;
  readonly startedAt: string;
  readonly lastPoll: string;
  readonly activeJobs: DaemonActiveJobView[];
  readonly queued: number[];
  readonly completed: DaemonCompletedJobView[];
}

async function readJournalStatus(ports: DaemonPorts): Promise<JournalSnapshot> {
  const entries = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  const activeMap = new Map<number, DaemonActiveJobView>();
  const completed: DaemonCompletedJobView[] = [];
  let startedAt = "unknown";
  let lastPoll = "never";
  if (!entries.ok || entries.value.length === 0) {
    return { hasState: false, startedAt, lastPoll, activeJobs: [], queued: [], completed };
  }
  for (const e of entries.value) {
    if (e.type === "daemon.started") startedAt = e.at;
    else if (e.type === "daemon.poll") lastPoll = e.at;
    else if (e.type === "daemon.spawn" && typeof e.data.issue === "number") {
      const title = typeof e.data.title === "string" ? e.data.title : "—";
      activeMap.set(e.data.issue, { issue: e.data.issue, title, startedAt: e.at });
    } else if (e.type === "daemon.reap" && typeof e.data.issue === "number") {
      activeMap.delete(e.data.issue);
      const result = typeof e.data.result === "string" ? e.data.result : "unknown";
      const dur = typeof e.data.duration === "string" ? e.data.duration : "—";
      completed.push({ issue: e.data.issue, result, duration: dur });
    }
  }
  return {
    hasState: true,
    startedAt,
    lastPoll,
    activeJobs: [...activeMap.values()],
    queued: [],
    completed,
  };
}

/** `shipwright daemon status`: combines PID liveness, `RunJournal` state, and legacy fallback. */
export async function runDaemonStatus(
  ports: DaemonPorts,
  configPath?: string,
): Promise<Result<DaemonStatusView, AdapterError>> {
  const loaded = await loadDaemonConfig(ports, configPath);
  if (!loaded.ok) return loaded;
  const pid = await ports.runtime.readPid();
  const running = pid !== null && (await ports.runtime.isPidAlive(pid));
  const stalePid = pid !== null && !running;
  const journal = await readJournalStatus(ports);
  const legacy = journal.hasState ? null : await ports.obs.readLegacyState();
  const nowSec = Math.floor(ports.now() / 1000);
  const rawActive = journal.hasState ? journal.activeJobs : (legacy?.activeJobs ?? []);
  const activeJobs = rawActive.map((j) => {
    const startMs = Date.parse(j.startedAt);
    const ageSecs =
      running && Number.isFinite(startMs)
        ? Math.max(0, nowSec - Math.floor(startMs / 1000))
        : undefined;
    return ageSecs === undefined ? j : { ...j, ageSecs };
  });
  return ok({
    running,
    pid: running ? pid : null,
    stalePid,
    maxParallel: loaded.value.config.maxParallel,
    hasState: journal.hasState || legacy !== null,
    startedAt: journal.hasState ? journal.startedAt : (legacy?.startedAt ?? "unknown"),
    lastPoll: journal.hasState ? journal.lastPoll : (legacy?.lastPoll ?? "never"),
    activeJobs,
    queued: journal.hasState ? journal.queued : (legacy?.queued ?? []),
    completed: journal.hasState ? journal.completed : (legacy?.completed ?? []),
  });
}

/** `shipwright daemon stop`: sends durable `shutdown` signal, stops PID gracefully, kills tmux. */
export async function runDaemonStop(
  ports: DaemonPorts,
): Promise<Result<{ readonly message: string }, AdapterError>> {
  const pid = await ports.runtime.readPid();
  if (pid === null) {
    return err({ kind: "not_found", message: "No daemon PID file found. Is the daemon running?" });
  }
  if (!(await ports.runtime.isPidAlive(pid))) {
    await ports.runtime.removePid();
    await ports.runtime.removeShutdownFlag();
    return ok({ message: `Daemon process (PID: ${pid}) is not running — cleaned up` });
  }
  await ports.durability.signals.send({
    runId: DAEMON_CONTROL_STREAM,
    name: "shutdown",
    payload: { requestedAt: new Date(ports.now()).toISOString(), pid },
  });
  await ports.runtime.touchShutdownFlag();
  for (let i = 0; i < 30; i++) {
    if (!(await ports.runtime.isPidAlive(pid))) break;
    await ports.runtime.sleep(1000);
  }
  if (await ports.runtime.isPidAlive(pid)) {
    await ports.runtime.signalProcessTree(pid, "SIGTERM");
    await ports.runtime.sleep(2000);
    if (await ports.runtime.isPidAlive(pid)) {
      await ports.runtime.signalProcessTree(pid, "SIGKILL");
    }
  }
  await ports.runtime.removePid();
  await ports.runtime.removeShutdownFlag();
  await ports.runtime.killTmuxSession("sw-daemon");
  return ok({ message: "Daemon stopped" });
}

/** `shipwright daemon logs`: tails daemon activity log or journal entries. */
export async function runDaemonLogs(
  ports: DaemonPorts,
  follow: boolean,
  onLine: (line: string) => void,
): Promise<Result<{ readonly found: boolean; readonly lines: readonly string[] }, AdapterError>> {
  const fileTail = await ports.obs.readLogTail(100);
  if (fileTail !== null) {
    if (follow) {
      await ports.obs.followLog(onLine);
      return ok({ found: true, lines: [] });
    }
    return ok({ found: true, lines: fileTail });
  }
  const entries = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  if (entries.ok && entries.value.length > 0) {
    const lines = entries.value
      .slice(-100)
      .map((e) => `[${e.at}] [${e.type}] ${JSON.stringify(e.data)}`);
    return ok({ found: true, lines });
  }
  return ok({ found: false, lines: [] });
}
