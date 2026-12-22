import type { RunSummary } from "../../../shared/kernel/run-summary";
import { resolveAcceptance } from "./acceptance-mode";
import type {
  PipelineStartOptions,
  PipelineState,
  PipelineStatus,
  PipelineTemplate,
  StageDefinition,
  StageId,
  StageStatus,
} from "./pipeline-types";
import { unusedSettings } from "./stage-settings";
import { quoteField, readField } from "./state-field";

export function renderPipelineStateMarkdown(
  state: PipelineState,
  startedAt: string,
  updatedAt: string,
  logs: readonly string[],
): string {
  const stageLines = Object.entries(state.stageStatuses).map(([id, st]) => `  ${id}: ${st}`);
  return [
    "---",
    `run_id: "${state.runId}"`,
    `pipeline: ${state.templateName}`,
    `goal: ${quoteField(state.goal)}`,
    `status: ${state.status}`,
    `issue: "${state.issueNumber}"`,
    `branch: "${state.branch}"`,
    `current_stage: ${state.currentStage}`,
    `started_at: ${startedAt}`,
    `updated_at: ${updatedAt}`,
    "stages:",
    ...(stageLines.length > 0 ? stageLines : ["  intake: pending"]),
    "---",
    "",
    "## Log",
    ...logs,
    "",
  ].join("\n");
}

export interface ParsedPipelineState {
  readonly runId?: string;
  readonly pipeline?: string;
  readonly goal?: string;
  readonly status?: PipelineStatus;
  readonly issue?: string;
  readonly branch?: string;
  readonly currentStage?: StageId | "";
  readonly stages: Readonly<Record<string, StageStatus>>;
}

export function parsePipelineStateMarkdown(md: string): ParsedPipelineState {
  const get = (key: string): string | undefined => readField(md, key)?.trim();
  const stages: Record<string, StageStatus> = {};
  const lines = md.split("\n");
  let inStages = false;
  for (const line of lines) {
    if (/^stages:\s*$/.test(line)) {
      inStages = true;
      continue;
    }
    if (inStages) {
      const m = /^\s{2}([a-z_]+):\s*([a-z_]+)\s*$/.exec(line);
      if (m?.[1] && m[2]) stages[m[1]] = m[2] as StageStatus;
      else if (line.trim() === "---" || !line.startsWith(" ")) inStages = false;
    }
  }
  return {
    runId: get("run_id") || undefined,
    pipeline: get("pipeline") || undefined,
    goal: get("goal") || undefined,
    status: (get("status") as PipelineStatus | undefined) || undefined,
    issue: get("issue") ?? "",
    branch: get("branch") || undefined,
    currentStage: (get("current_stage") as StageId | "" | undefined) ?? "",
    stages,
  };
}

export function renderPipelineList(templates: readonly PipelineTemplate[]): string {
  if (templates.length === 0) return "No pipeline templates found.";
  const lines = ["━━━ Pipeline Templates ━━━", ""];
  for (const t of templates) {
    const enabled = t.stages
      .filter((s) => s.enabled)
      .map((s) => s.id)
      .join(" → ");
    const gates = t.stages.filter((s) => s.enabled && s.gate === "approve").length;
    lines.push(
      `  ${t.name}`,
      `    ${t.description}`,
      `    ${enabled}`,
      `    (${gates} approval gates)`,
      "",
    );
  }
  return lines.join("\n");
}

function gateFor(s: StageDefinition) {
  if (s.gate === "approve") return "  [gate: approve]";
  if (s.gate === "skip") return "  [skip]";
  return "";
}

export function renderPipelineShow(t: PipelineTemplate): string {
  const lines = [`━━━ Pipeline: ${t.name} ━━━`, `  ${t.description}`, "", "  Defaults:"];
  for (const [k, v] of Object.entries(t.defaults)) lines.push(`    ${k}: ${String(v)}`);
  lines.push("", "  Stages:");
  for (const s of t.stages) {
    const mark = s.enabled ? "✓" : "○";
    const gate = gateFor(s);
    lines.push(`    ${mark} ${s.id}${gate}`);
  }
  const unused = unusedSettings(t);
  if (unused.length > 0) lines.push("", `  ⚠ Set, but not used: ${unused.join(", ")}`);
  return lines.join("\n");
}

export function renderNoPipelineHere(newest: RunSummary | undefined): string {
  const here = "No pipeline state found in this folder.";
  if (!newest) return here;
  const what = newest.issue ? `issue #${newest.issue}` : newest.id;
  const pr = newest.prUrl ? `, ${newest.prUrl}` : "";
  return [
    here,
    `The newest run that ended on this machine: ${what}, ${newest.status}, ${newest.durationS}s${pr}.`,
    "`shipwright trace list` shows every run.",
  ].join("\n");
}

export function renderPipelineStatus(parsed: ParsedPipelineState): string {
  const lines = [
    `━━━ Pipeline Status: ${parsed.pipeline ?? "standard"} ━━━`,
    `  Status:  ${parsed.status ?? "unknown"}`,
    `  Goal:    ${parsed.goal ?? ""}`,
    `  Branch:  ${parsed.branch ?? ""}`,
    `  Stage:   ${parsed.currentStage || "none"}`,
    "  Stages:",
  ];
  for (const [id, st] of Object.entries(parsed.stages)) lines.push(`    ${id}: ${st}`);
  return lines.join("\n");
}

export function renderDryRun(template: PipelineTemplate, opts: PipelineStartOptions): string {
  const enabled = template.stages.filter((s) => s.enabled).map((s) => s.id);
  const gated = template.stages.filter((s) => s.enabled && s.gate === "approve").map((s) => s.id);
  const goal = opts.goal || (opts.issueNumber ? `Issue #${opts.issueNumber}` : "(none)");
  return [
    "━━━ Dry Run: Pipeline Validation ━━━",
    `  Pipeline: ${template.name}`,
    `  Goal:     ${goal}`,
    `  Base:     ${opts.baseBranch}`,
    `  Stages:   ${enabled.join(" → ")}`,
    `  Gates:    ${opts.skipGates ? "skipped (--skip-gates)" : gated.join(", ") || "none"}`,
    `  Acceptance tests: ${resolveAcceptance(opts, template).acceptanceMode}`,
    "  Dry run complete — no branches or artifacts were created.",
  ].join("\n");
}
