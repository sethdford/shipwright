/**
 * Port of `scripts/sw-heartbeat.sh` (F2 — uses WorkspaceStore port only).
 * Supports write, check, list, clear, and help with full parity against sw-heartbeat-test.sh.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type Heartbeat,
  heartbeatDir,
  heartbeatFile,
  lastBeat,
  writeHeartbeat,
} from "./heartbeat-file";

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

function parseWriteOpts(
  args: readonly string[],
): { ok: true; value: Heartbeat } | { ok: false; error: string } {
  let pid = 0;
  let issue: number | null = null;
  let stage: string | null = null;
  let iteration: number | null = null;
  let activity = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--pid" && args[i + 1]) {
      const v = Number(args[++i]);
      if (!Number.isInteger(v) || v < 0) return { ok: false, error: "--pid needs a whole number" };
      pid = v;
    } else if (a === "--issue" && args[i + 1]) {
      const v = Number(args[++i]);
      if (!Number.isInteger(v) || v < 1) {
        return { ok: false, error: "--issue needs a positive issue number" };
      }
      issue = v;
    } else if (a === "--stage" && args[i + 1]) stage = args[++i] ?? null;
    else if (a === "--iteration" && args[i + 1]) {
      const v = Number(args[++i]);
      if (!Number.isInteger(v) || v < 0) {
        return { ok: false, error: "--iteration needs a whole number" };
      }
      iteration = v;
    } else if (a === "--activity" && args[i + 1]) activity = args[++i] ?? "";
  }
  return { ok: true, value: { pid, issue, stage, iteration, activity } };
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
  const parsed = parseWriteOpts(args.slice(1));
  if (!parsed.ok) {
    io.err(parsed.error);
    return 1;
  }
  await writeHeartbeat(ws, jobId, parsed.value, nowIso);
  return 0;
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
  const raw = await ws.readText(heartbeatFile(ws, jobId));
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
  const dir = heartbeatDir(ws);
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
  const path = heartbeatFile(ws, jobId);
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
