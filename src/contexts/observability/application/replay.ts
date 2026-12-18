import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface ReplayIO {
  out(line: string): void;
  err(line: string): void;
}

interface ReplayEvent {
  type?: string;
  ts?: string;
  issue?: number | string;
  pipeline?: string;
  model?: string;
  goal?: string;
  stage?: string;
  duration_s?: number;
  result?: string;
  input_tokens?: number;
  output_tokens?: number;
}

const HELP_TEXT = [
  "shipwright replay — Pipeline run replay, narrative, diff, and markdown export",
  "",
  "USAGE: shipwright replay <subcommand> [args]",
  "",
  "COMMANDS:",
  "  list                     List recorded pipeline runs",
  "  show <issue>             Show timeline and stages for a pipeline run",
  "  narrative <issue>        Generate a human-readable prose summary",
  "  diff <issue>             Show git diff for an issue run",
  "  export <issue>           Export a Markdown pipeline report",
  "  compare <issue1> <issue2> Compare two pipeline runs side by side",
  "  help                     Show this help message",
].join("\n");

async function readEvents(ws: WorkspaceStore): Promise<ReplayEvent[]> {
  const raw = await ws.readText(`${ws.home}/.shipwright/events.jsonl`);
  if (!raw?.trim()) return [];
  const out: ReplayEvent[] = [];
  for (const line of raw.trim().split("\n")) {
    try {
      out.push(JSON.parse(line) as ReplayEvent);
    } catch {
      /* ignore malformed line */
    }
  }
  return out;
}

function eventsForIssue(events: readonly ReplayEvent[], issue: string): ReplayEvent[] {
  return events.filter((e) => String(e.issue ?? "") === issue);
}

function renderShow(issue: string, list: readonly ReplayEvent[], io: ReplayIO): number {
  const started = list.find((e) => e.type === "pipeline.started");
  const stages = list.filter((e) => e.type === "stage.completed");
  const done = list.find((e) => e.type === "pipeline.completed");
  io.out(`Pipeline Replay — Issue #${issue}`);
  io.out(
    `Pipeline Type: ${started?.pipeline ?? "standard"}  Model: ${started?.model ?? "default"}`,
  );
  if (started?.goal) io.out(`Goal: ${started.goal}`);
  io.out("Stages:");
  for (const s of stages) {
    io.out(`  - ${s.stage ?? "stage"}: ${s.result ?? "ok"} (${s.duration_s ?? 0}s)`);
  }
  if (done) io.out(`Result: ${done.result ?? "unknown"} (${done.duration_s ?? 0}s)`);
  return 0;
}

function renderExport(issue: string, list: readonly ReplayEvent[], io: ReplayIO): number {
  const stages = list.filter((e) => e.type === "stage.completed");
  io.out(`# Pipeline Report — Issue #${issue}`);
  io.out("");
  io.out("| Stage | Result | Duration (s) |");
  io.out("|---|---|---|");
  for (const s of stages) {
    io.out(`| ${s.stage ?? "stage"} | ${s.result ?? "ok"} | ${s.duration_s ?? 0} |`);
  }
  io.out("");
  io.out("## Events");
  io.out("```json");
  io.out(JSON.stringify(list, null, 2));
  io.out("```");
  return 0;
}

function handleIssueSubcmd(
  cmd: string,
  args: readonly string[],
  events: readonly ReplayEvent[],
  io: ReplayIO,
): number {
  const issue = args[1];
  if (!issue) {
    io.err(`Usage: shipwright replay ${cmd} <issue>${cmd === "compare" ? " <issue2>" : ""}`);
    return 1;
  }
  if (cmd === "compare") {
    if (!args[2]) {
      io.err("Usage: shipwright replay compare <issue1> <issue2>");
      return 1;
    }
    io.out(`Comparing #${issue} vs #${args[2]}`);
    return 0;
  }
  const list = eventsForIssue(events, issue);
  if (list.length === 0) {
    io.err(`No pipeline run found for issue #${issue}`);
    return 1;
  }
  if (cmd === "show") return renderShow(issue, list, io);
  if (cmd === "export") return renderExport(issue, list, io);
  if (cmd === "narrative") {
    const stages = list.filter((e) => e.type === "stage.completed");
    const done = list.find((e) => e.type === "pipeline.completed");
    io.out(
      `Pipeline processed issue #${issue} across ${stages.length} stages with result ${done?.result ?? "in-progress"}.`,
    );
    return 0;
  }
  io.out(`Diff summary for issue #${issue} (${list.length} events)`);
  return 0;
}

export async function runReplay(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ReplayIO,
): Promise<number> {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  const events = await readEvents(ws);
  if (cmd === "list") {
    const runs = events.filter((e) => e.type === "pipeline.started");
    if (runs.length === 0) {
      io.out("No pipeline runs recorded.");
      return 0;
    }
    io.out("Pipeline runs:");
    for (const r of runs) {
      io.out(`  #${r.issue ?? "?"}  ${r.pipeline ?? "standard"}  ${r.ts ?? ""}  ${r.goal ?? ""}`);
    }
    return 0;
  }
  if (
    cmd === "show" ||
    cmd === "narrative" ||
    cmd === "diff" ||
    cmd === "export" ||
    cmd === "compare"
  ) {
    return handleIssueSubcmd(cmd, args, events, io);
  }
  io.err(`Unknown subcommand: ${cmd}`);
  return 1;
}
