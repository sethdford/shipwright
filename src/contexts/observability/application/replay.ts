import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { type RunSummary, summarizeRuns } from "../../../shared/kernel/run-summary";
import {
  renderComparison,
  renderNarrative,
  renderRunExport,
  renderRunList,
  renderRunShow,
} from "../domain/replay-render";

export interface ReplayIO {
  out(line: string): void;
  err(line: string): void;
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

/** The newest run of an issue, with its events. */
interface IssueRun {
  readonly run: RunSummary;
  readonly events: readonly RunEvent[];
}

function newestRun(events: readonly RunEvent[], issue: string): IssueRun | null {
  const run = summarizeRuns(events).findLast((candidate) => candidate.issue === issue);
  if (!run) return null;
  const own = events.filter((e) =>
    e.run_id ? e.run_id === run.id : String(e.issue ?? "") === issue && e.ts >= run.startedAt,
  );
  return { run, events: own };
}

async function showDiff(issue: string, ws: WorkspaceStore, io: ReplayIO): Promise<number> {
  const res = await ws.run(["git", "log", `--grep=#${issue}\\b`, "-E", "-p", "--stat"]);
  if (res.exitCode !== 0 || !res.stdout.trim()) {
    io.err(`No commit in this repository names issue #${issue}`);
    return 1;
  }
  io.out(res.stdout.trimEnd());
  return 0;
}

const RENDERERS: Readonly<Record<string, (found: IssueRun) => string>> = {
  show: ({ run, events }) => renderRunShow(run, events),
  export: ({ run, events }) => renderRunExport(run, events),
  narrative: ({ run }) => renderNarrative(run),
};

async function handleIssueCommand(
  cmd: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: ReplayIO,
): Promise<number> {
  const count = cmd === "compare" ? 2 : 1;
  const issues = args.slice(1, 1 + count).map((arg) => arg.replace(/^#/, ""));
  if (issues.length < count) {
    io.err(`Usage: shipwright replay ${cmd} <issue>${cmd === "compare" ? " <issue2>" : ""}`);
    return 1;
  }
  const events = await ws.runEvents();
  const found: IssueRun[] = [];
  for (const issue of issues) {
    const run = newestRun(events, issue);
    if (!run) {
      io.err(`No pipeline run found for issue #${issue}`);
      return 1;
    }
    found.push(run);
  }
  const [first, second] = found;
  if (cmd === "diff") return showDiff(issues[0] ?? "", ws, io);
  if (first && second) io.out(renderComparison(first.run, second.run));
  else if (first) io.out(RENDERERS[cmd]?.(first) ?? "");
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
  if (cmd === "list") {
    io.out(renderRunList(summarizeRuns(await ws.runEvents())));
    return 0;
  }
  if (cmd in RENDERERS || cmd === "diff" || cmd === "compare") {
    return handleIssueCommand(cmd, args, ws, io);
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
