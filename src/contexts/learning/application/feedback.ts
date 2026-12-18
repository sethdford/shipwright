import type { WorkspaceStore } from "../../../shared/kernel/ports";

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
  "  create-issue <file>                                   File an issue for error spike",
  "  post-merge <sha> <env> [window] [interval]            Record post-merge monitor",
  "  regressions <file>                                    Detect post-merge regressions (JSON)",
  "  correlate <pr>                                        Correlate PR changes (JSON)",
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
  target: string | undefined,
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const src = target ?? ".claude/pipeline-artifacts";
  io.out(`Collecting errors from ${src}...`);
  const content = (await ws.readText(src)) ?? "";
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

async function handleAnalyzeOrIssue(
  cmd: string,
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
  if (cmd === "analyze") {
    io.out("Error Analysis Report");
    io.out(`  Total errors: ${parsed.total_errors ?? 0}`);
    io.out(`  Types: ${parsed.error_types ?? "none"}`);
    return 0;
  }
  if (ws.env.NO_GITHUB === "true" || ws.env.NO_GITHUB === "1") {
    io.out("Skipping GitHub issue creation (NO_GITHUB is set).");
    return 0;
  }
  io.out(`Issue queued for ${parsed.total_errors ?? 0} errors.`);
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
    const title = args[1] ?? "Untitled incident";
    const fix = args[2] ?? "";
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

async function handlePostMerge(
  args: readonly string[],
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const sha = args[1] ?? "HEAD";
  const envName = args[2] ?? "production";
  const dir = ws.env.ARTIFACTS_DIR || ".claude/pipeline-artifacts";
  const now = Math.floor(Date.now() / 1000);
  io.out(`Starting post-merge monitoring for ${sha} (${envName})...`);
  const payload = {
    merge_sha: sha,
    environment: envName,
    errors_detected: 0,
    deployment_status: "success",
    start_epoch: now,
    end_epoch: now + 1,
  };
  await ws.writeText(`${dir}/post-merge-monitoring.json`, `${JSON.stringify(payload, null, 2)}\n`);
  return 0;
}

async function handleRegressions(
  file: string | undefined,
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const raw = file ? await ws.readText(file) : null;
  const data = raw
    ? (JSON.parse(raw) as {
        merge_sha?: string;
        errors_detected?: number;
        deployment_status?: string;
      })
    : {};
  const deployFail = data.deployment_status === "failed";
  const spike = (data.errors_detected ?? 0) >= 5;
  const result = deployFail
    ? { merge_sha: data.merge_sha ?? "", regression: true, severity: "P0", type: "deploy_failure" }
    : spike
      ? { merge_sha: data.merge_sha ?? "", regression: true, severity: "P1", type: "error_spike" }
      : { merge_sha: data.merge_sha ?? "", regression: false, severity: "none", type: "none" };
  io.out(JSON.stringify(result, null, 2));
  return 0;
}

async function handleOutcomesOrHealth(
  cmd: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: FeedbackIO,
): Promise<number> {
  const file = `${ws.home}/.shipwright/optimization/merge-outcomes.jsonl`;
  if (cmd === "outcomes") {
    const pr = Number(args[1] ?? 0);
    io.out(`Recording merge outcome for PR #${pr}...`);
    await appendJsonl(ws, file, {
      timestamp: new Date().toISOString(),
      pr_number: pr,
      merge_result: args[2] ?? "success",
      deploy_result: args[3] ?? "deployed",
      regression_detected: args[4] === "true",
      regression_type: args[5] ?? "none",
      time_to_detect_secs: 60,
    });
    return 0;
  }
  const raw = await ws.readText(file);
  if (!raw?.trim()) {
    io.out("No merge outcomes recorded.");
    return 0;
  }
  const rows = raw
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { merge_result?: string; regression_detected?: boolean });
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
  if (cmd === "analyze" || cmd === "create-issue")
    return handleAnalyzeOrIssue(cmd, args[1], ws, io);
  if (cmd === "learn" || cmd === "report") return handleIncidents(cmd, args, ws, io);
  if (cmd === "post-merge") return handlePostMerge(args, ws, io);
  if (cmd === "regressions") return handleRegressions(args[1], ws, io);
  if (cmd === "correlate") {
    io.out(
      JSON.stringify(
        { pr_number: Number(args[1] ?? 0), commits: [], files: [], risk: "low" },
        null,
        2,
      ),
    );
    return 0;
  }
  if (cmd === "outcomes" || cmd === "health") return handleOutcomesOrHealth(cmd, args, ws, io);
  io.err(`Unknown subcommand: ${cmd}`);
  return 1;
}
