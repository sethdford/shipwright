import type { RunEvent } from "../../../shared/kernel/run-history";
import { countRuns, type RunSummary, summarizeRuns } from "../../../shared/kernel/run-summary";
import type { DaemonJobRecord, DaemonStateSnapshot } from "../domain/status-types";

export interface MissionControlSources {
  runEvents(): Promise<readonly RunEvent[]>;
  readDaemonState(): Promise<DaemonStateSnapshot | null>;
}

export interface MissionControlIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright mission-control — Unified fleet & pipeline command center",
  "",
  "USAGE: shipwright mission-control <command> [args]",
  "",
  "COMMANDS:",
  "  show                    Show mission control overview",
  "  help                    Show this help message",
].join("\n");

function describeRun(run: RunSummary, jobs: readonly DaemonJobRecord[]): string {
  const job = jobs.find((candidate) => String(candidate.issue) === run.issue);
  const what = run.issue ? `#${run.issue} ${job?.title ?? run.goal ?? ""}` : (run.goal ?? run.id);
  const pid = job?.pid ? ` (pid ${job.pid})` : "";
  return `  ${what.split("\n")[0]?.trim()} stage=${run.lastStage ?? "intake"}${pid}`;
}

const section = (title: string, lines: readonly string[]): string[] => [
  title,
  ...(lines.length === 0 ? ["  (none)"] : lines),
];

async function handleShow(sources: MissionControlSources, io: MissionControlIO): Promise<number> {
  const [events, daemon] = await Promise.all([sources.runEvents(), sources.readDaemonState()]);
  const runs = summarizeRuns(events);
  const count = countRuns(runs);
  const jobs = daemon?.active_jobs ?? [];
  const lines = (status: RunSummary["status"]) =>
    runs.filter((run) => run.status === status).map((run) => describeRun(run, jobs));
  const numbers = [
    `Active: ${count.active}`,
    `Queued: ${daemon?.queued.length ?? 0}`,
    `Waiting for you: ${count.waiting}`,
    `Completed: ${count.succeeded}`,
    `Failed: ${count.failed}`,
  ];
  io.out("═══ MISSION CONTROL ═══");
  io.out("Summary Statistics");
  io.out(`  ${numbers.join("  ")}`);
  for (const line of section("Active Pipelines", lines("running"))) io.out(line);
  for (const line of section("Waiting for your approval", lines("waiting"))) io.out(line);
  return 0;
}

export async function runMissionControl(
  args: readonly string[],
  sources: MissionControlSources,
  io: MissionControlIO,
): Promise<number> {
  const cmd = args[0] ?? "show";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "show") return handleShow(sources, io);
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
