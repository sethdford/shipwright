/**
 * Port of `scripts/sw-heartbeat.sh` (F2 — uses WorkspaceStore port only).
 * Supports write, check, list, clear, and help with full parity against sw-heartbeat-test.sh.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface HeartbeatIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "Shipwright Heartbeat",
  "",
  "USAGE",
  "  shipwright heartbeat <command> [options]",
  "",
  "COMMANDS",
  "  write <job-id>    Write/update heartbeat for a job",
  "  check <job-id>    Check if a job is alive (exit 0) or stale (exit 1)",
  "  list              List all active heartbeats as JSON",
  "  clear <job-id>    Remove heartbeat file for a job",
  "",
  "WRITE OPTIONS",
  "  --pid <pid>          Process ID to measure memory and CPU of",
  "  --issue <num>        Issue number",
  "  --stage <stage>      Pipeline stage name",
  "  --iteration <n>      Build iteration number",
  "  --activity <desc>    Description of current activity",
  "",
  "CHECK OPTIONS",
  "  --timeout <secs>     Staleness threshold (default: 120)",
].join("\n");

function hbDir(ws: WorkspaceStore): string {
  return ws.env.HEARTBEAT_DIR || `${ws.home}/.shipwright/heartbeats`;
}

function parseWriteOpts(args: readonly string[]): {
  pid: number;
  issue: number | null;
  stage: string | null;
  iteration: number | null;
  activity: string;
} {
  let pid = 0;
  let issue: number | null = null;
  let stage: string | null = null;
  let iteration: number | null = null;
  let activity = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--pid" && args[i + 1]) pid = Number(args[++i]) || 0;
    else if (a === "--issue" && args[i + 1]) issue = Number(args[++i]);
    else if (a === "--stage" && args[i + 1]) stage = args[++i] ?? null;
    else if (a === "--iteration" && args[i + 1]) iteration = Number(args[++i]);
    else if (a === "--activity" && args[i + 1]) activity = args[++i] ?? "";
  }
  return { pid, issue, stage, iteration, activity };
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

async function handleWrite(
  args: readonly string[],
  ws: WorkspaceStore,
  io: HeartbeatIO,
  nowIso: string,
): Promise<number> {
  const jobId = args[0];
  if (!jobId) {
    io.err("Usage: shipwright heartbeat write <job-id> [options]");
    return 1;
  }
  const opts = parseWriteOpts(args.slice(1));
  const metrics = await sampleProcMetrics(ws, opts.pid);
  const payload = {
    pid: opts.pid,
    issue: opts.issue,
    stage: opts.stage,
    iteration: opts.iteration,
    memory_mb: metrics.memoryMb,
    cpu_pct: metrics.cpuPct,
    last_activity: opts.activity,
    updated_at: nowIso,
  };
  await ws.writeText(`${hbDir(ws)}/${jobId}.json`, `${JSON.stringify(payload, null, 2)}\n`);
  return 0;
}

/** When the job was last heard from, or NaN when the file does not say. */
function lastBeat(raw: string): number {
  try {
    const { updated_at } = JSON.parse(raw) as { updated_at?: unknown };
    return typeof updated_at === "string" ? Date.parse(updated_at) : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

async function handleCheck(
  args: readonly string[],
  ws: WorkspaceStore,
  io: HeartbeatIO,
  nowMs: number,
): Promise<number> {
  const jobId = args[0];
  if (!jobId) {
    io.err("Usage: shipwright heartbeat check <job-id> [--timeout <secs>]");
    return 1;
  }
  let timeout = 120;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--timeout" && args[i + 1]) timeout = Number(args[++i]);
  }
  if (Number.isNaN(timeout) || timeout < 0) {
    io.err("--timeout needs a number of seconds");
    return 1;
  }
  const raw = await ws.readText(`${hbDir(ws)}/${jobId}.json`);
  if (!raw) {
    io.err(`No heartbeat found for job: ${jobId}`);
    return 1;
  }
  const hbMs = lastBeat(raw);
  if (!Number.isFinite(hbMs)) {
    io.err(`Invalid heartbeat file for job: ${jobId}`);
    return 1;
  }
  const ageSecs = Math.max(0, Math.floor((nowMs - hbMs) / 1000));
  if (ageSecs <= timeout) {
    io.out(`✓ Job ${jobId} alive (${ageSecs}s ago)`);
    return 0;
  }
  io.out(`⚠ Job ${jobId} stale (${ageSecs}s ago, timeout: ${timeout}s)`);
  return 1;
}

async function handleList(ws: WorkspaceStore, io: HeartbeatIO): Promise<number> {
  const dir = hbDir(ws);
  const files = (await ws.listDir(dir)).filter((f) => f.endsWith(".json")).sort(byCodeUnit);
  const rows: Record<string, unknown>[] = [];
  for (const f of files) {
    const raw = await ws.readText(`${dir}/${f}`);
    if (!raw) continue;
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      rows.push({ ...obj, job_id: f.replace(/\.json$/, "") });
    } catch {
      /* skip malformed json */
    }
  }
  io.out(JSON.stringify(rows, null, 2));
  return 0;
}

async function handleClear(
  args: readonly string[],
  ws: WorkspaceStore,
  io: HeartbeatIO,
): Promise<number> {
  const jobId = args[0];
  if (!jobId) {
    io.err("Usage: shipwright heartbeat clear <job-id>");
    return 1;
  }
  const path = `${hbDir(ws)}/${jobId}.json`;
  if (await ws.exists(path)) {
    await ws.remove(path);
    io.out(`✓ Cleared heartbeat for job: ${jobId}`);
  } else {
    io.out(`⚠ No heartbeat found for job: ${jobId}`);
  }
  return 0;
}

export async function runHeartbeat(
  args: readonly string[],
  ws: WorkspaceStore,
  io: HeartbeatIO,
  nowMs = Date.now(),
): Promise<number> {
  const cmd = args[0] ?? "help";
  const rest = args.slice(1);
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "write") return handleWrite(rest, ws, io, new Date(nowMs).toISOString());
  if (cmd === "check") return handleCheck(rest, ws, io, nowMs);
  if (cmd === "list") return handleList(ws, io);
  if (cmd === "clear") return handleClear(rest, ws, io);
  io.err(`Unknown command: ${cmd}\n\n${HELP_TEXT}`);
  return 1;
}
