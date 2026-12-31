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

const NUMBER_OPTS = new Map<string, "pid" | "issue" | "iteration">([
  ["--pid", "pid"],
  ["--issue", "issue"],
  ["--iteration", "iteration"],
]);

/** Digits only: `Number` alone reads `""` and `" "` as 0, and takes `1e3` and `0x10`. */
const wholeNumber = (text: string): number | null => {
  const n = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(n) ? n : null;
};

/** A job id names a file in the heartbeat folder, so it must not be able to leave it. */
const JOB_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/** The job id in `args[0]`, or null once the reason it cannot be used is printed. */
function jobIdFrom(args: readonly string[], usage: string, io: HeartbeatIO): string | null {
  const jobId = args[0];
  if (!jobId) {
    io.err(usage);
    return null;
  }
  if (!JOB_ID.test(jobId)) {
    const rule = "letters, digits, '.', '-' and '_', with no leading dot";
    io.err(`A job id holds only ${rule}, got ${JSON.stringify(jobId)}`);
    return null;
  }
  return jobId;
}

type HeartbeatDraft = { -readonly [K in keyof Heartbeat]: Heartbeat[K] };

function parseWriteOpts(
  args: readonly string[],
): { ok: true; value: Heartbeat } | { ok: false; error: string } {
  const draft: HeartbeatDraft = { pid: 0, issue: null, stage: null, iteration: null, activity: "" };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i] ?? "";
    const value = args[i + 1];
    const field = NUMBER_OPTS.get(flag);
    if (field) {
      const n = wholeNumber(value ?? "");
      if (n === null) {
        const got = value === undefined ? "no value" : JSON.stringify(value);
        return { ok: false, error: `${flag} needs a whole number of 0 or more, got ${got}` };
      }
      draft[field] = n;
      i++;
    } else if (value && (flag === "--stage" || flag === "--activity")) {
      draft[flag === "--stage" ? "stage" : "activity"] = value;
      i++;
    }
  }
  return { ok: true, value: draft };
}

async function handleWrite(
  args: readonly string[],
  ws: WorkspaceStore,
  io: HeartbeatIO,
  nowIso: string,
): Promise<number> {
  const jobId = jobIdFrom(args, "Usage: shipwright heartbeat write <job-id> [options]", io);
  if (jobId === null) return 1;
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
  const jobId = jobIdFrom(
    args,
    "Usage: shipwright heartbeat check <job-id> [--timeout <secs>]",
    io,
  );
  if (jobId === null) return 1;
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
  const jobId = jobIdFrom(args, "Usage: shipwright heartbeat clear <job-id>", io);
  if (jobId === null) return 1;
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
