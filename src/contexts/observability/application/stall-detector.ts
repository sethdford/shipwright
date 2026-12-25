import { byCodeUnit } from "../../../shared/kernel/order";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { heartbeatDir, heartbeatFile, lastBeat } from "./heartbeat-file";

export interface StallDetectorIO {
  out(line: string): void;
  err(line: string): void;
}

/** A run writes a heartbeat every 30 seconds, so after 5 minutes without one it hangs or is dead. */
const CONFIG = { stall_timeout_seconds: 300, check_interval_seconds: 30 };

const HELP_TEXT = [
  "shipwright stall-detector — Find runs that hang or died, and stop them",
  "",
  "USAGE: shipwright stall-detector <command> [args]",
  "",
  "A run writes a heartbeat every 30 seconds. One without a heartbeat for 5 minutes has stalled.",
  "",
  "COMMANDS:",
  "  check             The stalled runs, as JSON",
  "  status            The same for people",
  "  watch             Check every 30 seconds, and tell of each run that stalls",
  "  abort <job-id>    Stop a run and forget its heartbeat",
  "  config            The two times above, as JSON",
  "  help              Show this help message",
].join("\n");

interface Beating {
  readonly job: string;
  /** Null when the heartbeat does not say when it was written. */
  readonly quietMs: number | null;
}

async function beatingJobs(ws: WorkspaceStore, nowMs: number): Promise<readonly Beating[]> {
  const files = (await ws.listDir(heartbeatDir(ws))).filter((f) => f.endsWith(".json"));
  const read = async (file: string): Promise<Beating> => {
    const at = lastBeat((await ws.readText(`${heartbeatDir(ws)}/${file}`)) ?? "");
    return { job: file.replace(/\.json$/, ""), quietMs: Number.isNaN(at) ? null : nowMs - at };
  };
  return Promise.all(files.toSorted(byCodeUnit).map(read));
}

const hasStalled = ({ quietMs }: Beating): boolean =>
  quietMs !== null && quietMs > CONFIG.stall_timeout_seconds * 1000;

const describe = ({ job, quietMs }: Beating): string =>
  `${job}: no heartbeat for ${Math.round((quietMs ?? 0) / 60_000)} min`;

async function check(ws: WorkspaceStore, io: StallDetectorIO, nowMs: number): Promise<number> {
  const jobs = await beatingJobs(ws, nowMs);
  const stalled = jobs.filter(hasStalled).map(({ job }) => job);
  const answer = { checked_at: new Date(nowMs).toISOString(), pipeline_count: jobs.length };
  io.out(JSON.stringify({ ...answer, stalled }, null, 2));
  return 0;
}

async function status(ws: WorkspaceStore, io: StallDetectorIO, nowMs: number): Promise<number> {
  const jobs = await beatingJobs(ws, nowMs);
  const stalled = jobs.filter(hasStalled);
  io.out(`${jobs.length} running, ${stalled.length} stalled`);
  for (const job of stalled) io.out(`  ⚠ ${describe(job)}`);
  return 0;
}

/** Runs until someone stops it. */
async function watch(ws: WorkspaceStore, io: StallDetectorIO, now: () => number): Promise<number> {
  io.out(`Checking every ${CONFIG.check_interval_seconds} s. Stop with Ctrl-C.`);
  let told: readonly string[] = [];
  for (;;) {
    const stalled = (await beatingJobs(ws, now())).filter(hasStalled);
    for (const job of stalled) if (!told.includes(job.job)) io.out(`⚠ ${describe(job)}`);
    told = stalled.map(({ job }) => job);
    const waited = await ws.run(["sleep", String(CONFIG.check_interval_seconds)]);
    if (waited.exitCode !== 0) return 0;
  }
}

function pidOf(heartbeat: string): number {
  try {
    const { pid } = JSON.parse(heartbeat) as { pid?: unknown };
    return typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? pid : 0;
  } catch {
    return 0;
  }
}

/** The pid may belong to another program by now, so its command must be that of a run. */
async function isRun(ws: WorkspaceStore, pid: number): Promise<boolean> {
  if (pid === 0) return false;
  const { stdout } = await ws.run(["ps", "-o", "args=", "-p", String(pid)], { timeoutMs: 2_000 });
  return /\bpipeline (start|resume)\b/.test(stdout);
}

async function abort(
  ws: WorkspaceStore,
  io: StallDetectorIO,
  job: string | undefined,
): Promise<number> {
  const heartbeat = job && !/[/\\]/.test(job) ? await ws.readText(heartbeatFile(ws, job)) : null;
  if (!job || heartbeat === null) {
    io.err(`No heartbeat found for ${job ?? "(none)"}`);
    return 1;
  }
  const pid = pidOf(heartbeat);
  const running = await isRun(ws, pid);
  if (running && (await ws.run(["kill", "-TERM", String(pid)])).exitCode !== 0) {
    io.err(`Could not stop ${job} (process ${pid})`);
    return 1;
  }
  await ws.remove(heartbeatFile(ws, job));
  io.out(running ? `Stopped ${job} (process ${pid})` : `${job} was no longer running`);
  return 0;
}

export async function runStallDetector(
  args: readonly string[],
  ws: WorkspaceStore,
  io: StallDetectorIO,
  now: () => number = Date.now,
): Promise<number> {
  const [cmd = "help", job] = args;
  if (cmd === "check") return check(ws, io, now());
  if (cmd === "status") return status(ws, io, now());
  if (cmd === "watch") return watch(ws, io, now);
  if (cmd === "abort") return abort(ws, io, job);
  if (cmd === "config" || cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(cmd === "config" ? JSON.stringify(CONFIG, null, 2) : HELP_TEXT);
    return 0;
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
