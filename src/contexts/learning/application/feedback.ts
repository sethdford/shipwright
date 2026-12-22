import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { summarizeRuns } from "../../../shared/kernel/run-summary";

export interface FeedbackIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright feedback — Production feedback loop, regression detection, and merge health",
  "",
  "USAGE: shipwright feedback <subcommand> [args]",
  "",
  "SUBCOMMANDS:",
  "  collect <path>                                        Collect errors from logs",
  "  analyze <file>                                        Analyze collected errors",
  "  learn <title> <fix>                                   Record an incident lesson",
  "  report                                                Show incident report",
  "  regressions <file>                                    Detect post-merge regressions (JSON)",
  "  outcomes <pr> <merge> <deploy> <reg> <type>           Record merge outcome",
  "  health [days]                                         Show merge health statistics",
  "  help                                                  Show this help message",
].join("\n");

async function appendJsonl(ws: WorkspaceStore, path: string, obj: unknown): Promise<void> {
  const prev = (await ws.readText(path)) ?? "";
  await ws.writeText(path, `${prev}${JSON.stringify(obj)}\n`);
}

async function resolveRepoRoot(ws: WorkspaceStore): Promise<string> {
  try {
    const r = await ws.run(["git", "rev-parse", "--show-toplevel"]);
    if (r.exitCode === 0 && r.stdout.trim()) return r.stdout.trim();
  } catch {
    /* fallback */
  }
  return ws.cwd;
}

async function handleCollect(
  src: string | undefined,
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const content = src ? await ws.readText(src) : null;
  if (content === null) {
    io.err(`Cannot read the log file: ${src ?? "(none given)"}`);
    return 1;
  }
  io.out(`Collecting errors from ${src}...`);
  const matches = content.split("\n").filter((l) => /error|exception|fatal/i.test(l));
  const root = await resolveRepoRoot(ws);
  const outPath = `${root}/.claude/pipeline-artifacts/errors-collected.json`;
  const payload = {
    total_errors: matches.length,
    error_types: matches.slice(0, 10).join(";"),
    source: src,
  };
  await ws.writeText(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  io.out(`Collected ${matches.length} error(s).`);
  io.out(`Saved to ${outPath}`);
  return 0;
}

async function handleAnalyze(
  file: string | undefined,
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  if (!file || !(await ws.exists(file))) {
    io.err(`Error file not found: ${file ?? "(none)"}`);
    return 1;
  }
  const raw = (await ws.readText(file)) ?? "{}";
  const parsed = JSON.parse(raw) as { total_errors?: number; error_types?: string };
  io.out("Error Analysis Report");
  io.out(`  Total errors: ${parsed.total_errors ?? 0}`);
  io.out(`  Types: ${parsed.error_types ?? "none"}`);
  return 0;
}

async function handleIncidents(
  cmd: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const file = `${ws.home}/.shipwright/incidents.jsonl`;
  if (cmd === "learn") {
    const [, title, fix] = args;
    if (!title || !fix) {
      io.err("Usage: shipwright feedback learn <title> <fix>");
      return 1;
    }
    await appendJsonl(ws, file, { timestamp: new Date().toISOString(), title, fix });
    io.out(`Incident captured: ${title}`);
    return 0;
  }
  const raw = await ws.readText(file);
  if (!raw?.trim()) {
    io.out("No incidents recorded.");
    return 0;
  }
  const lines = raw.trim().split("\n");
  io.out("Incident Report");
  io.out(`Total incidents: ${lines.length}`);
  return 0;
}

function resultFor(
  deployFail: boolean,
  data: { merge_sha?: string; errors_detected?: number; deployment_status?: string },
  spike: boolean,
) {
  if (deployFail)
    return {
      merge_sha: data.merge_sha ?? "",
      regression: true,
      severity: "P0",
      type: "deploy_failure",
    };
  if (spike)
    return {
      merge_sha: data.merge_sha ?? "",
      regression: true,
      severity: "P1",
      type: "error_spike",
    };
  return { merge_sha: data.merge_sha ?? "", regression: false, severity: "none", type: "none" };
}

async function handleRegressions(
  file: string | undefined,
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const raw = file ? await ws.readText(file) : null;
  if (raw === null) {
    io.err(`Cannot read the monitoring result: ${file ?? "(none given)"}`);
    return 1;
  }
  const data = JSON.parse(raw) as {
    merge_sha?: string;
    errors_detected?: number;
    deployment_status?: string;
  };
  if (data.errors_detected === undefined && data.deployment_status === undefined) {
    io.err(`${file} has neither errors_detected nor deployment_status, so nothing was checked`);
    return 1;
  }
  const deployFail = data.deployment_status === "failed";
  const spike = (data.errors_detected ?? 0) >= 5;
  const result = resultFor(deployFail, data, spike);
  io.out(JSON.stringify(result, null, 2));
  return 0;
}

const mergeOutcomesPath = (ws: WorkspaceStore): string =>
  `${ws.home}/.shipwright/optimization/merge-outcomes.jsonl`;

async function handleOutcomes(
  args: readonly string[],
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const pr = Number(args[1]);
  const [, , merge, deploy, regression] = args;
  if (!Number.isInteger(pr) || pr <= 0 || !merge || !deploy || !regression) {
    io.err("Usage: shipwright feedback outcomes <pr> <merge> <deploy> <true|false> [type]");
    return 1;
  }
  io.out(`Recording merge outcome for PR #${pr}...`);
  await appendJsonl(ws, mergeOutcomesPath(ws), {
    timestamp: new Date().toISOString(),
    pr_number: pr,
    merge_result: merge,
    deploy_result: deploy,
    regression_detected: regression === "true",
    regression_type: args[5] ?? "none",
  });
  return 0;
}

interface MergeOutcome {
  pr_number?: number;
  merge_result?: string;
  regression_detected?: boolean;
}

/** The pull requests that a pipeline merged and that nobody recorded an outcome for. */
function mergedByRuns(
  events: readonly RunEvent[],
  recorded: readonly MergeOutcome[],
): readonly MergeOutcome[] {
  const known = new Set(recorded.map((row) => row.pr_number));
  return summarizeRuns(events)
    .filter((run) => run.merged && run.prUrl)
    .map((run) => ({ pr_number: Number(run.prUrl?.split("/").at(-1)), merge_result: "success" }))
    .filter((row) => !known.has(row.pr_number));
}

async function handleHealth(ws: WorkspaceStore, io: FeedbackIO): Promise<number> {
  const recorded = ((await ws.readText(mergeOutcomesPath(ws))) ?? "")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as MergeOutcome);
  const rows = [...recorded, ...mergedByRuns(await ws.runEvents(), recorded)];
  if (rows.length === 0) {
    io.out("No merge outcomes recorded.");
    return 0;
  }
  const okCount = rows.filter((r) => r.merge_result === "success").length;
  const regCount = rows.filter((r) => r.regression_detected).length;
  const rate = rows.length > 0 ? Math.round((okCount / rows.length) * 100) : 0;
  io.out("Merge Statistics");
  io.out(`  Total: ${rows.length}`);
  io.out(`  Success Rate: ${rate}%`);
  io.out(`  Regressions: ${regCount}`);
  return 0;
}

export async function runFeedback(
  args: readonly string[],
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "collect") return handleCollect(args[1], ws, io);
  if (cmd === "analyze") return handleAnalyze(args[1], ws, io);
  if (cmd === "learn" || cmd === "report") return handleIncidents(cmd, args, ws, io);
  if (cmd === "regressions") return handleRegressions(args[1], ws, io);
  if (cmd === "outcomes") return handleOutcomes(args, ws, io);
  if (cmd === "health") return handleHealth(ws, io);
  io.err(`Unknown subcommand: ${cmd}`);
  return 1;
}
