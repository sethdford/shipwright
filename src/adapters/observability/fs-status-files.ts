import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type {
  DaemonCompletionRecord,
  DaemonJobRecord,
  HeartbeatRecord,
  TaskListRecord,
  TeamConfigRecord,
  TrackerConfigRecord,
} from "../../contexts/observability";
import { byCodeUnit } from "../../shared/kernel/order";

export function readJsonSafe(path: string): unknown | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function readTeamConfigs(homeDir: string): readonly TeamConfigRecord[] {
  const dir = join(homeDir, ".claude", "teams");
  if (!isDir(dir)) return [];
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort(byCodeUnit);
  return names.map((name) => {
    const cfgPath = join(dir, name, "config.json");
    if (!existsSync(cfgPath)) return { name, members: 0, has_config: false };
    const parsed = readJsonSafe(cfgPath);
    const membersArr = isRecord(parsed) && Array.isArray(parsed.members) ? parsed.members : [];
    const memberNames = membersArr
      .filter(isRecord)
      .map((m) => (typeof m.name === "string" ? m.name : ""))
      .filter(Boolean);
    return { name, members: membersArr.length, has_config: true, memberNames };
  });
}

export function readTaskLists(homeDir: string): readonly TaskListRecord[] {
  const dir = join(homeDir, ".claude", "tasks");
  if (!isDir(dir)) return [];
  const teams = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort(byCodeUnit);
  return teams.map((team) => {
    const teamDir = join(dir, team);
    const files = readdirSync(teamDir, { withFileTypes: true }).filter(
      (f) => f.isFile() && f.name.endsWith(".json"),
    );
    let completed = 0;
    let in_progress = 0;
    let pending = 0;
    for (const file of files) {
      const parsed = readJsonSafe(join(teamDir, file.name));
      const st = isRecord(parsed) ? parsed.status : undefined;
      if (st === "completed") completed++;
      else if (st === "in_progress") in_progress++;
      else if (st === "pending") pending++;
    }
    return { team, total: files.length, completed, in_progress, pending };
  });
}

export function readTrackerConfigFile(homeDir: string): TrackerConfigRecord | null {
  const parsed = readJsonSafe(join(homeDir, ".shipwright", "tracker-config.json"));
  if (!isRecord(parsed)) return null;
  const provider = typeof parsed.provider === "string" ? parsed.provider : "none";
  if (!provider || provider === "none") return null;
  let url: string | null = null;
  if (provider === "jira" && isRecord(parsed.jira) && typeof parsed.jira.base_url === "string") {
    url = parsed.jira.base_url;
  }
  return { provider, url };
}

export function readRemoteMachinesFile(
  homeDir: string,
): readonly Readonly<Record<string, unknown>>[] {
  const parsed = readJsonSafe(join(homeDir, ".shipwright", "machines.json"));
  if (!isRecord(parsed) || !Array.isArray(parsed.machines)) return [];
  return parsed.machines.filter(isRecord);
}

export function parseDaemonStatePayload(
  raw: Record<string, unknown>,
  running: boolean,
  pid: number | null,
) {
  const active_jobs = Array.isArray(raw.active_jobs)
    ? (raw.active_jobs.filter(isRecord) as DaemonJobRecord[])
    : [];
  const queued = Array.isArray(raw.queued)
    ? raw.queued.filter((n): n is number => typeof n === "number")
    : [];
  const completedRaw = Array.isArray(raw.completed)
    ? (raw.completed.filter(isRecord) as DaemonCompletionRecord[])
    : [];
  const recent_completions = [...completedRaw].reverse().slice(0, 20);
  const titles: Record<string, string> = {};
  if (isRecord(raw.titles)) {
    for (const [k, v] of Object.entries(raw.titles)) {
      if (typeof v === "string") titles[k] = v;
    }
  }
  return {
    running,
    pid,
    started_at: typeof raw.started_at === "string" ? raw.started_at : null,
    last_poll: typeof raw.last_poll === "string" ? raw.last_poll : null,
    active_jobs,
    queued,
    recent_completions,
    titles,
  };
}

const textOr = <T>(value: unknown, otherwise: T): string | T =>
  typeof value === "string" ? value : otherwise;
const numberOr = <T>(value: unknown, otherwise: T): number | T =>
  typeof value === "number" ? value : otherwise;
const numberOrText = (value: unknown): number | string | null =>
  numberOr(value, null) ?? textOr(value, null);

async function readHeartbeat(
  path: string,
  isAlive: (pid: number) => Promise<boolean>,
): Promise<HeartbeatRecord> {
  const parsed = readJsonSafe(path);
  const rec = isRecord(parsed) ? parsed : {};
  const pid = Number(rec.pid);
  return {
    job_id: basename(path, ".json"),
    stage: textOr(rec.stage, "unknown"),
    timestamp: textOr(rec.timestamp, null),
    iteration: numberOr(rec.iteration, 0),
    pid: numberOrText(rec.pid),
    alive: Number.isFinite(pid) && pid > 0 && (await isAlive(pid)),
    issue: numberOrText(rec.issue),
    last_activity: textOr(rec.last_activity, null),
    updated_at: textOr(rec.updated_at, null),
    memory_mb: numberOr(rec.memory_mb, 0),
  };
}

export async function readHeartbeatsDir(
  homeDir: string,
  isAlive: (pid: number) => Promise<boolean>,
): Promise<readonly HeartbeatRecord[]> {
  const dir = join(homeDir, ".shipwright", "heartbeats");
  if (!isDir(dir)) return [];
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith(".json"))
    .map((f) => f.name)
    .sort(byCodeUnit);
  const out: HeartbeatRecord[] = [];
  for (const file of files) out.push(await readHeartbeat(join(dir, file), isAlive));
  return out;
}
