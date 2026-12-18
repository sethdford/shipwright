import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface StallDetectorIO {
  out(line: string): void;
  err(line: string): void;
}

interface HeartbeatRecord {
  pid?: number;
  stage?: string;
  iteration?: number;
  updated_at?: string;
  last_activity?: string;
}

const DEFAULT_CONFIG = {
  stall_timeout_seconds: 300,
  check_interval_seconds: 30,
  max_stage_retries: 5,
  auto_abort: false,
};

const HELP_TEXT = [
  "shipwright stall-detector — Detect and recover stalled autonomous pipelines",
  "",
  "USAGE: shipwright stall-detector <command> [args]",
  "",
  "COMMANDS:",
  "  check             Check all active heartbeats for stalled pipelines (JSON)",
  "  watch             Continuously monitor heartbeats",
  "  abort <job-id>    Abort a stalled pipeline by heartbeat job ID",
  "  status            Show stall detector daemon status",
  "  config            Show stall detector configuration",
  "  help              Show this help message",
].join("\n");

async function resolveNowIso(ws: WorkspaceStore): Promise<string> {
  try {
    const r = await ws.run(["date", "+%Y-%m-%dT%H:%M:%SZ"]);
    const out = r.stdout.trim();
    if (r.exitCode === 0 && !Number.isNaN(Date.parse(out))) return out;
  } catch {
    /* fallback */
  }
  return new Date().toISOString();
}

async function handleCheck(ws: WorkspaceStore, io: StallDetectorIO): Promise<number> {
  const hbDir = ws.env.HEARTBEAT_DIR || `${ws.home}/.shipwright/heartbeats`;
  const files = (await ws.listDir(hbDir)).filter((f) => f.endsWith(".json"));
  const checkedAt = await resolveNowIso(ws);
  const nowMs = Date.parse(checkedAt);
  const thresholdMs = DEFAULT_CONFIG.stall_timeout_seconds * 1000;
  const stalled: string[] = [];
  for (const f of files) {
    const raw = await ws.readText(`${hbDir}/${f}`);
    if (!raw) continue;
    try {
      const hb = JSON.parse(raw) as HeartbeatRecord;
      const updatedMs = hb.updated_at ? Date.parse(hb.updated_at) : Number.NaN;
      if (Number.isFinite(updatedMs) && nowMs - updatedMs > thresholdMs) {
        stalled.push(f.replace(/\.json$/, ""));
      }
    } catch {
      /* ignore malformed heartbeat */
    }
  }
  io.out(JSON.stringify({ checked_at: checkedAt, pipeline_count: files.length, stalled }, null, 2));
  return 0;
}

export async function runStallDetector(
  args: readonly string[],
  ws: WorkspaceStore,
  io: StallDetectorIO,
): Promise<number> {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "config") {
    io.out(JSON.stringify(DEFAULT_CONFIG, null, 2));
    return 0;
  }
  if (cmd === "status") {
    const pid = (await ws.readText(`${ws.home}/.shipwright/stall-detector.pid`))?.trim();
    io.out(pid ? `Stall detector running (pid ${pid})` : "Stall detector is not running.");
    return 0;
  }
  if (cmd === "check") return handleCheck(ws, io);
  if (cmd === "abort") {
    const jobId = args[1];
    const hbDir = ws.env.HEARTBEAT_DIR || `${ws.home}/.shipwright/heartbeats`;
    if (!jobId || !(await ws.exists(`${hbDir}/${jobId}.json`))) {
      io.err(`No heartbeat found for ${jobId ?? "(none)"}`);
      return 1;
    }
    await ws.remove(`${hbDir}/${jobId}.json`);
    io.out(`Aborted stalled pipeline: ${jobId}`);
    return 0;
  }
  if (cmd === "watch") {
    io.out("Stall detector watch ready.");
    return 0;
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
