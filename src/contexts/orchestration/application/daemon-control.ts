import type { JournalEntry } from "../../../shared/kernel/durability";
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
import { foldUsageLimit, type UsageLimitView } from "../domain/usage-limit-pause";
import { describeHold, FREED_EVENT, HELD_EVENT } from "./daemon-hold";
import {
  DAEMON_CONTROL_STREAM,
  DAEMON_EVENTS_STREAM,
  daemonSession,
  onMachine,
} from "./daemon-journal";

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
  readonly queued: readonly number[];
  readonly completed: DaemonCompletedJobView[];
  readonly hold: string | null;
  readonly usageLimit: UsageLimitView;
}

const HOLD_EVENTS = [HELD_EVENT, FREED_EVENT, "daemon.started"];

/** Why the daemon takes no new issues, when that is the last thing it said about it. */
function holdOf(rows: readonly JournalEntry[]): string | null {
  const last = rows.findLast((row) => HOLD_EVENTS.includes(row.type));
  if (last?.type !== HELD_EVENT) return null;
  return describeHold({ gate: String(last.data.gate), detail: String(last.data.detail) });
}

async function readJournalStatus(
  ports: DaemonPorts,
): Promise<Result<JournalSnapshot, AdapterError>> {
  const entries = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  if (!entries.ok) return err({ kind: "failed", message: entries.error.message });
  const rows = entries.value;
  const activeMap = new Map<number, DaemonActiveJobView>();
  const completed: DaemonCompletedJobView[] = [];
  for (const { type, at, data } of rows) {
    const { issue } = data;
    if (typeof issue !== "number") continue;
    const text = (key: string, otherwise: string): string => {
      const value = data[key];
      return typeof value === "string" ? value : otherwise;
    };
    if (type === "daemon.spawn") {
      activeMap.set(issue, { issue, title: text("title", "—"), startedAt: at });
    } else if (type === "daemon.reap") {
      activeMap.delete(issue);
      completed.push({ issue, result: text("result", "unknown"), duration: text("duration", "—") });
    }
  }
  const lastAt = (type: string) => rows.findLast((row) => row.type === type)?.at;
  return ok({
    hasState: rows.length > 0,
    startedAt: lastAt("daemon.started") ?? "unknown",
    lastPoll: lastAt("daemon.poll") ?? "never",
    activeJobs: [...activeMap.values()],
    queued: [...new Set(await ports.obs.queuedIssues())],
    completed,
    hold: holdOf(rows),
    usageLimit: foldUsageLimit(rows),
  });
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
  const told = await readJournalStatus(ports);
  if (!told.ok) return told;
  const journal = told.value;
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
    hold: running ? journal.hold : null,
    usageLimit: { ...journal.usageLimit, maxResumes: loaded.value.config.usageLimitMaxResumes },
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
    runId: onMachine(DAEMON_CONTROL_STREAM, ports.machine),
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
  await ports.runtime.killTmuxSession(daemonSession(ports));
  return ok({ message: "Daemon stopped" });
}

const LOG_LINES = 100;
const FOLLOW_EVERY_MS = 1_000;

const logLine = (e: JournalEntry): string => `[${e.at}] [${e.type}] ${JSON.stringify(e.data)}`;

/** `shipwright daemon logs`: what the daemon wrote to the journal, or an older daemon to its file. */
export async function runDaemonLogs(
  ports: DaemonPorts,
  follow: boolean,
  onLine: (line: string) => void,
): Promise<Result<{ readonly found: boolean }, AdapterError>> {
  for (let shown = -1; ; await ports.runtime.sleep(FOLLOW_EVERY_MS)) {
    const entries = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
    if (!entries.ok) return err({ kind: "failed", message: entries.error.message });
    const all = entries.value;
    for (const e of shown < 0 ? all.slice(-LOG_LINES) : all.slice(shown)) onLine(logLine(e));
    shown = all.length;
    if (follow) continue;
    const older = shown === 0 ? await ports.obs.readLogTail(LOG_LINES) : null;
    for (const line of older ?? []) onLine(line);
    return ok({ found: shown > 0 || older !== null });
  }
}
