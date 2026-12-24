/** Pure F2 application use case for `shipwright decompose`. */
import { err, type Result } from "../../../shared/kernel/result";
import {
  analyzeCriticalPath,
  type DecomposeAnalysis,
  type DecomposeCommandRequest,
  type DecomposeRunOutcome,
  parseDecomposeAnalysis,
  parseDecomposeArgs,
  renderDecomposeHelp,
  topoSortSubtasks,
  validateDecomposeDag,
  visualizeDecomposeDag,
} from "../domain/decompose";
import type { DecomposePort } from "../ports";
import type { SplitPort } from "../split-ports";
import { analyzeIssue } from "./decompose-analysis";
import { advanceSplits, affordRun, splitIssue } from "./split";

async function resolveAnalysis(
  issue: string,
  port: DecomposePort,
): Promise<Result<DecomposeAnalysis, string>> {
  const issueNum = Number(issue);
  if (!Number.isInteger(issueNum) || issueNum <= 0) return err(`Invalid issue number: ${issue}`);
  if (port.isOffline()) return err("Reading an issue needs GitHub, and NO_GITHUB is set");
  return analyzeIssue(port, issueNum);
}

async function handleAnalyze(issue: string, port: DecomposePort): Promise<DecomposeRunOutcome> {
  const res = await resolveAnalysis(issue, port);
  if (!res.ok) return { exitCode: 1, stdout: "", stderr: `✗ ${res.error}\n` };
  const a = res.value;
  await port.recordEvent("decompose.analyzed", {
    issue: a.issue_number,
    complexity: a.complexity_score,
  });
  const tail = a.should_decompose
    ? `⚠ Issue is too ambitious (complexity=${a.complexity_score}, hours=${a.estimated_hours})\nRun 'shipwright decompose decompose ${issue}' to save the subtasks for the pipeline\n`
    : "✓ Issue is simple enough for a single pipeline run\n";
  return {
    exitCode: 0,
    stdout: `\n▸ Issue Complexity Analysis\n▸ Analyzing issue #${issue}...\n\n${JSON.stringify(a, null, 2)}\n\n${tail}`,
    stderr: "",
  };
}

async function handleDecomposeOrAuto(
  issue: string,
  silent: boolean,
  port: DecomposePort,
): Promise<DecomposeRunOutcome> {
  const res = await resolveAnalysis(issue, port);
  if (!res.ok) return { exitCode: 1, stdout: "", stderr: `✗ ${res.error}\n` };
  const a = res.value;
  if (!a.should_decompose) {
    await port.recordEvent("decompose.skipped", { issue: a.issue_number, reason: "simple" });
    return {
      exitCode: 0,
      stdout: silent ? "" : `✓ Issue #${issue} is simple enough — no decomposition needed\n`,
      stderr: "",
    };
  }
  const saved = await port.savePlan(a);
  if (!saved.ok) return { exitCode: 1, stdout: "", stderr: `✗ ${saved.error.message}\n` };
  await port.recordEvent(silent ? "decompose.auto_completed" : "decompose.completed", {
    issue: a.issue_number,
    subtaskCount: a.subtasks.length,
  });
  return { exitCode: 0, stdout: silent ? "" : renderSaved(a), stderr: "" };
}

function renderSaved(a: DecomposeAnalysis): string {
  const after = (deps: readonly number[]) =>
    deps.length > 0 ? ` (after ${deps.map((d) => d + 1).join(", ")})` : "";
  return [
    "",
    `▸ Issue #${a.issue_number}: ${a.reasoning}`,
    "",
    `✓ Split into ${a.subtasks.length} subtasks:`,
    ...a.subtasks.map((t, i) => `  ${i + 1}. ${t.title}${after(t.depends_on)}`),
    "",
    `Saved. 'shipwright pipeline start --issue ${a.issue_number}' plans with them. No GitHub issues were created.`,
    "",
  ].join("\n");
}

async function handleSchedule(
  analysis: DecomposeAnalysis,
  issueArg: string | undefined,
  port: DecomposePort,
): Promise<DecomposeRunOutcome> {
  const valid = validateDecomposeDag(analysis);
  if (!valid.valid) return { exitCode: 1, stdout: "", stderr: `✗ Invalid DAG: ${valid.error}\n` };
  const sorted = topoSortSubtasks(analysis);
  if (!sorted.ok) return { exitCode: 1, stdout: "", stderr: `✗ ${sorted.error}\n` };
  const issueId = issueArg ?? String(analysis.issue_number);
  const saved = await port.saveSchedule(issueId, sorted.value);
  if (!saved.ok) return { exitCode: 1, stdout: "", stderr: `✗ ${saved.error.message}\n` };
  const wavesText = sorted.value.waves
    .map((w) => {
      const tasks = w.tasks.map((t) => `[${t}]`).join(", ");
      return `  Wave ${w.wave}: Tasks ${tasks}`;
    })
    .join("\n");
  await port.recordEvent("decompose.scheduled", {
    issue: issueId,
    totalTasks: sorted.value.total_tasks,
    waves: sorted.value.max_wave,
  });
  return {
    exitCode: 0,
    stdout: `\n▸ DAG Scheduling\n\n✓ DAG is acyclic\n\n${visualizeDecomposeDag(analysis, "text")}\n▸ Execution Waves:\n${wavesText}\n\n✓ Schedule saved to: ${saved.value}\n\n`,
    stderr: "",
  };
}

async function handleFileCommand(
  req: Extract<DecomposeCommandRequest, { kind: "schedule" | "critical-path" | "visualize" }>,
  port: DecomposePort,
): Promise<DecomposeRunOutcome> {
  const raw = await port.readFile(req.file);
  if (!raw.ok) return { exitCode: 1, stdout: "", stderr: `✗ File not found: ${req.file}\n` };
  const parsed = parseDecomposeAnalysis(raw.value);
  if (!parsed.ok) return { exitCode: 1, stdout: "", stderr: `✗ ${parsed.error}\n` };
  const analysis = parsed.value;
  if (req.kind === "visualize") {
    await port.recordEvent("decompose.visualized", { file: req.file, format: req.format });
    return {
      exitCode: 0,
      stdout: `\n${visualizeDecomposeDag(analysis, req.format)}\n`,
      stderr: "",
    };
  }
  if (req.kind === "critical-path") {
    const cp = analyzeCriticalPath(analysis);
    await port.recordEvent("decompose.critical_path_analyzed", { file: req.file });
    return {
      exitCode: 0,
      stdout: `\n▸ Critical Path Analysis\n\n${JSON.stringify(cp, null, 2)}\n\n`,
      stderr: "",
    };
  }
  return handleSchedule(analysis, req.issue, port);
}

type SplitRequest = Extract<DecomposeCommandRequest, { kind: "issue-split" | "advance" }>;

async function handleSplit(
  req: SplitRequest,
  port: DecomposePort,
  splits: () => SplitPort,
): Promise<DecomposeRunOutcome> {
  const refuse = (why: string) => ({ exitCode: 1, stdout: "", stderr: `✗ ${why}\n` });
  if (port.isOffline()) return refuse("Split issues live on GitHub, and NO_GITHUB is set");
  if (req.kind === "advance") return advanceSplits(splits());
  const issue = Number(req.issue);
  if (!Number.isInteger(issue) || issue <= 0) return refuse(`Invalid issue number: ${req.issue}`);
  return req.verb === "split" ? splitIssue(issue, splits(), port) : affordRun(issue, splits());
}

/** Runs `shipwright decompose` against an injected `DecomposePort`. */
export async function runDecompose(
  argv: readonly string[],
  port: DecomposePort,
  version: string,
  splits: () => SplitPort,
): Promise<DecomposeRunOutcome> {
  const parsed = parseDecomposeArgs(argv);
  if (!parsed.ok) {
    return {
      exitCode: 1,
      stdout: "Run 'sw decompose help' for usage\n",
      stderr: `✗ ${parsed.error}\n`,
    };
  }
  const req = parsed.value;
  if (req.kind === "help") return { exitCode: 0, stdout: renderDecomposeHelp(), stderr: "" };
  if (req.kind === "version")
    return { exitCode: 0, stdout: `sw-decompose ${version}\n`, stderr: "" };
  if (req.kind === "analyze") return handleAnalyze(req.issue, port);
  if (req.kind === "decompose") return handleDecomposeOrAuto(req.issue, false, port);
  if (req.kind === "auto") return handleDecomposeOrAuto(req.issue, true, port);
  if (req.kind === "issue-split" || req.kind === "advance") return handleSplit(req, port, splits);
  return handleFileCommand(req, port);
}
