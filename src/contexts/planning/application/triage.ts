/** Pure F2 application use case for `shipwright triage`. */
import { assessIssue } from "../../intelligence";
import {
  prioritizeIssues,
  recommendTeam,
  summarizeTriageReport,
  type TriageCommandRequest,
  type TriageIssue,
  triageIssue,
} from "../domain/triage";
import {
  parseTriageArgs,
  renderPrioritizeOutput,
  renderTriageHelp,
  renderTriageReport,
} from "../domain/triage-render";
import type { TriagePort } from "../ports";
import { triageWithClaude } from "./triage-ai";

export interface TriageRunOutcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const analyzeIssue = (issue: TriageIssue) => triageIssue(issue, assessIssue(issue));

const judgeIssue = async (issue: TriageIssue, useAi: boolean, port: TriagePort) =>
  useAi ? triageWithClaude(port, issue, assessIssue(issue)) : analyzeIssue(issue);

function githubGuardError(port: TriagePort): TriageRunOutcome | null {
  const reason = port.unavailableReason();
  if (!reason) return null;
  return { exitCode: 1, stdout: "", stderr: `✗ ${reason}\n` };
}

async function handleAnalyze(
  req: Extract<TriageCommandRequest, { kind: "analyze" }>,
  port: TriagePort,
): Promise<TriageRunOutcome> {
  if (req.text !== undefined) {
    const issue = { number: req.issue, title: req.text, body: "", labels: [] };
    const analysis = await judgeIssue(issue, req.useAi, port);
    return { exitCode: 0, stdout: `${JSON.stringify(analysis, null, 2)}\n`, stderr: "" };
  }
  const blocked = githubGuardError(port);
  if (blocked) return blocked;
  const fetched = await port.viewIssue(req.issue);
  if (!fetched.ok) {
    return { exitCode: 1, stdout: "", stderr: `✗ Failed to fetch issue ${req.issue}\n` };
  }
  const analysis = await judgeIssue(fetched.value, req.useAi, port);
  await port.recordEvent("triage_analyzed", {
    issue: req.issue,
    type: analysis.type,
    complexity: analysis.complexity,
    risk: analysis.risk,
  });
  return { exitCode: 0, stdout: `${JSON.stringify(analysis, null, 2)}\n`, stderr: "" };
}

async function handleLabel(
  issue: string,
  useAi: boolean,
  port: TriagePort,
): Promise<TriageRunOutcome> {
  const blocked = githubGuardError(port);
  if (blocked) return blocked;
  const fetched = await port.viewIssue(issue);
  if (!fetched.ok) {
    return { exitCode: 1, stdout: "", stderr: `✗ Failed to fetch issue ${issue}\n` };
  }
  const analysis = await judgeIssue(fetched.value, useAi, port);
  const applied = await port.addLabels(issue, analysis.suggested_labels);
  if (!applied.ok) return { exitCode: 1, stdout: "", stderr: `✗ ${applied.error.message}\n` };
  await port.recordEvent("triage_labeled", { issue, labelCount: analysis.suggested_labels.length });
  const lines = analysis.suggested_labels.map((l) => `✓ Applied label: ${l}`);
  return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

/** Without GitHub the issue has no text, and an issue that nobody knows anything about is medium. */
async function readForTeam(issue: string, port: TriagePort): Promise<TriageIssue> {
  const fetched = port.unavailableReason() ? null : await port.viewIssue(issue);
  return fetched?.ok ? fetched.value : { number: issue, title: "", body: "", labels: [] };
}

async function handleTeam(issue: string, port: TriagePort): Promise<TriageRunOutcome> {
  const assessed = assessIssue(await readForTeam(issue, port));
  const recommendation = recommendTeam(assessed);
  await port.recordEvent("triage_team_recommended", {
    issue,
    template: recommendation.pipeline_template,
    agents: recommendation.agents,
    source: recommendation.source,
  });
  const { word: complexity, effort, risk } = assessed;
  const payload = { issue, complexity, risk: risk.level, effort, recommendation };
  return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr: "" };
}

async function handleBatchAndReport(
  req: Extract<TriageCommandRequest, { kind: "prioritize" | "batch" | "report" }>,
  port: TriagePort,
): Promise<TriageRunOutcome> {
  const blocked = githubGuardError(port);
  if (blocked) return blocked;
  const { kind } = req;
  const listed = await port.listOpenIssues(kind === "batch" ? 50 : 100, kind === "batch");
  if (!listed.ok) return { exitCode: 1, stdout: "", stderr: `✗ ${listed.error.message}\n` };
  if (kind === "prioritize") {
    const ranked = prioritizeIssues(listed.value.map(analyzeIssue));
    await port.recordEvent("triage_prioritized", { issueCount: ranked.length });
    return { exitCode: 0, stdout: renderPrioritizeOutput(ranked), stderr: "" };
  }
  if (kind === "report") {
    const summary = summarizeTriageReport(listed.value);
    await port.recordEvent("triage_report_generated", { issueCount: listed.value.length });
    return { exitCode: 0, stdout: renderTriageReport(summary), stderr: "" };
  }
  if (req.kind !== "batch") throw new Error(`no listing for ${kind}`);
  let labeled = 0;
  for (const item of listed.value) {
    const res = await handleLabel(item.number, req.useAi, port);
    if (res.exitCode === 0) labeled += 1;
  }
  await port.recordEvent("triage_batch_complete", { issueCount: listed.value.length });
  return {
    exitCode: 0,
    stdout: `✓ Labeled ${labeled} of ${listed.value.length} issues\n`,
    stderr: "",
  };
}

/** Runs `shipwright triage` against an injected `TriagePort`. */
export async function runTriage(
  argv: readonly string[],
  port: TriagePort,
): Promise<TriageRunOutcome> {
  const parsed = parseTriageArgs(argv);
  if (!parsed.ok) {
    return { exitCode: 1, stdout: renderTriageHelp(), stderr: `✗ ${parsed.error}\n` };
  }
  const req = parsed.value;
  if (req.kind === "help") return { exitCode: 0, stdout: renderTriageHelp(), stderr: "" };
  if (req.kind === "analyze") return handleAnalyze(req, port);
  if (req.kind === "label") return handleLabel(req.issue, req.useAi, port);
  if (req.kind === "team") return handleTeam(req.issue, port);
  return handleBatchAndReport(req, port);
}
