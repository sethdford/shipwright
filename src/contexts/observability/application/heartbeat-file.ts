/** The file in which a job says that it lives: ~/.shipwright/heartbeats/<job-id>.json. */
import type { WorkspaceStore } from "../../../shared/kernel/ports";

export function heartbeatDir(ws: WorkspaceStore): string {
  return ws.env.HEARTBEAT_DIR || `${ws.home}/.shipwright/heartbeats`;
}

async function sampleProcMetrics(
  ws: WorkspaceStore,
  pid: number,
): Promise<{ memoryMb: number; cpuPct: number }> {
  if (pid <= 0) return { memoryMb: 0, cpuPct: 0 };
  const rss = await ws.run(["ps", "-o", "rss=", "-p", String(pid)], { timeoutMs: 2_000 });
  const rssKb = Number(rss.stdout.trim());
  const memoryMb = Number.isFinite(rssKb) && rssKb > 0 ? Math.floor(rssKb / 1024) : 0;
  const cpu = await ws.run(["ps", "-o", "%cpu=", "-p", String(pid)], { timeoutMs: 2_000 });
  const cpuRaw = Number.parseInt(cpu.stdout.trim().split(".")[0] ?? "0", 10);
  return { memoryMb, cpuPct: Number.isFinite(cpuRaw) ? cpuRaw : 0 };
}

/** What a job says of itself. `activity` is for people. */
export interface Heartbeat {
  readonly pid: number;
  readonly issue: number | null;
  readonly stage: string | null;
  readonly iteration: number | null;
  readonly activity: string;
}

export const heartbeatFile = (ws: WorkspaceStore, jobId: string): string =>
  `${heartbeatDir(ws)}/${jobId}.json`;

export async function writeHeartbeat(
  ws: WorkspaceStore,
  jobId: string,
  { activity, ...beat }: Heartbeat,
  nowIso: string,
): Promise<void> {
  const { memoryMb, cpuPct } = await sampleProcMetrics(ws, beat.pid);
  const payload = {
    ...beat,
    memory_mb: memoryMb,
    cpu_pct: cpuPct,
    last_activity: activity,
    updated_at: nowIso,
  };
  await ws.writeText(heartbeatFile(ws, jobId), `${JSON.stringify(payload, null, 2)}\n`);
}

/** When the job was last heard from, or NaN when the file does not say. */
export function lastBeat(raw: string): number {
  try {
    const { updated_at } = JSON.parse(raw) as { updated_at?: unknown };
    return typeof updated_at === "string" ? Date.parse(updated_at) : Number.NaN;
  } catch {
    return Number.NaN;
  }
}
