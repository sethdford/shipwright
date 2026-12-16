import { err, ok, type Result } from "../../../shared/kernel/result";
import type {
  PipelineEffect,
  PipelineEvent,
  PipelineState,
  PipelineTemplate,
  StageDefinition,
  StageId,
  StageStatus,
} from "./pipeline-types";

export const DOMAIN_VERSION = 1;
export const TEMPLATE_VERSION = 1;

export interface DecideOutcome {
  readonly state: PipelineState;
  readonly effects: readonly PipelineEffect[];
}

function hasWholeLabel(labels: readonly string[], names: readonly string[]): boolean {
  const lower = labels.map((l) => l.trim().toLowerCase());
  return names.some((n) => lower.includes(n));
}

function hasSubLabel(labels: readonly string[], re: RegExp): boolean {
  return labels.some((l) => re.test(l));
}

/** Pure intelligence-based stage skip rules (mirrors pipeline-intelligence-skip.sh). */
export function shouldSkipStage(
  stage: StageId,
  ctx: Pick<PipelineState, "issueLabels" | "complexity" | "reassessmentSkips">,
): string | null {
  if (ctx.reassessmentSkips.includes(stage)) return "reassessment";
  if (stage === "compound_quality") {
    if (hasWholeLabel(ctx.issueLabels, ["doc", "docs", "documentation", "typo"])) {
      return "label:documentation";
    }
    if (hasSubLabel(ctx.issueLabels, /hotfix|urgent/i)) return "label:hotfix";
  }
  if (stage === "design" && ctx.complexity < 3) return "complexity";
  if (stage === "review" && hasWholeLabel(ctx.issueLabels, ["doc", "docs", "documentation"])) {
    return "label";
  }
  if (stage === "plan" && hasSubLabel(ctx.issueLabels, /hotfix|p0|urgent/i)) return "label:hotfix";
  return null;
}

function findNextStage(state: PipelineState): StageDefinition | undefined {
  return state.stages.find((s) => {
    if (!s.enabled) return false;
    const status = state.stageStatuses[s.id] ?? "pending";
    return status === "pending" || status === "waiting_approval";
  });
}

function enterStage(
  curr: PipelineState,
  next: StageDefinition,
  effects: PipelineEffect[],
): DecideOutcome {
  if (next.gate === "approve" && !curr.skipGates) {
    const waiting: PipelineState = {
      ...curr,
      status: "waiting_approval",
      currentStage: next.id,
      stageStatuses: { ...curr.stageStatuses, [next.id]: "waiting_approval" },
    };
    effects.push({ type: "await_signal", stage: next.id, signalName: `approve:${next.id}` });
    return { state: waiting, effects };
  }
  const running: PipelineState = {
    ...curr,
    status: "running",
    currentStage: next.id,
    stageStatuses: { ...curr.stageStatuses, [next.id]: "running" },
  };
  effects.push({ type: "run_stage", stage: next.id });
  return { state: running, effects };
}

function advance(state: PipelineState): DecideOutcome {
  let curr = state;
  const effects: PipelineEffect[] = [];
  while (true) {
    const next = findNextStage(curr);
    if (!next) {
      effects.push({ type: "finish", status: "complete" });
      return { state: { ...curr, status: "complete", currentStage: "" }, effects };
    }
    const skipReason = next.gate === "skip" ? "gate:skip" : shouldSkipStage(next.id, curr);
    if (skipReason) {
      curr = { ...curr, stageStatuses: { ...curr.stageStatuses, [next.id]: "skipped" } };
      effects.push({ type: "skip_stage", stage: next.id, reason: skipReason });
      continue;
    }
    return enterStage(curr, next, effects);
  }
}

const HEALABLE_STAGES = new Set<StageId>(["test", "review", "compound_quality", "audit"]);

function handleStageFailed(state: PipelineState, stage: StageId, error: string): DecideOutcome {
  const buildEnabled = state.stages.some((s) => s.id === "build" && s.enabled);
  if (HEALABLE_STAGES.has(stage) && buildEnabled && state.selfHealCount < state.maxSelfHeal) {
    const cycle = state.selfHealCount + 1;
    const reset: Record<string, StageStatus> = { ...state.stageStatuses, build: "running" };
    for (const s of HEALABLE_STAGES) if (reset[s] !== undefined) reset[s] = "pending";
    const healing: PipelineState = {
      ...state,
      status: "running",
      currentStage: "build",
      selfHealCount: cycle,
      lastError: error,
      stageStatuses: reset,
    };
    return {
      state: healing,
      effects: [
        { type: "self_heal", cycle, error },
        { type: "run_stage", stage: "build" },
      ],
    };
  }
  const failed: PipelineState = {
    ...state,
    status: "failed",
    lastError: error,
    stageStatuses: { ...state.stageStatuses, [stage]: "failed" },
  };
  return { state: failed, effects: [{ type: "finish", status: "failed" }] };
}

/** Pure pipeline state machine reducer: `decide(state, event) -> { state, effects }` (spec §6.1). */
export function decide(state: PipelineState, event: PipelineEvent): DecideOutcome {
  switch (event.type) {
    case "start":
      return advance({ ...state, status: "running" });
    case "signal_cancelled":
      return {
        state: { ...state, status: "aborted", lastError: event.reason ?? "aborted" },
        effects: [{ type: "finish", status: "aborted" }],
      };
    case "signal_approved":
      return {
        state: {
          ...state,
          status: "running",
          currentStage: event.stage,
          stageStatuses: { ...state.stageStatuses, [event.stage]: "running" },
        },
        effects: [{ type: "run_stage", stage: event.stage }],
      };
    case "stage_succeeded":
      return advance({
        ...state,
        ...(event.updates ?? {}),
        stageStatuses: { ...state.stageStatuses, [event.stage]: "complete" },
      });
    case "stage_failed":
      return handleStageFailed(state, event.stage, event.error);
  }
}

export interface QualityClassification {
  readonly security: number;
  readonly performance: number;
  readonly architecture: number;
  readonly testing: number;
  readonly correctness: number;
  readonly style: number;
  readonly route: "security" | "performance" | "architecture" | "testing" | "correctness";
}

const countMatches = (text: string, re: RegExp): number =>
  text.split("\n").filter((line) => re.test(line)).length;

/** Classifies findings across 6 categories and chooses routing target. */
export function classifyQualityFindings(input: {
  readonly adversarial?: string;
  readonly securityAudit?: string;
  readonly negativeReview?: string;
}): QualityClassification {
  const adv = input.adversarial ?? "";
  const secAudit = input.securityAudit ?? "";
  const neg = input.negativeReview ?? "";
  const security =
    countMatches(adv, /security|vulnerability|injection|xss|csrf|auth|crypt/i) +
    countMatches(secAudit, /critical|high|vulnerability/i) +
    countMatches(neg, /security|vulnerability/i);
  const performance = countMatches(
    adv,
    /performance|bottleneck|n\+1|memory|leak|slow|timeout|hang/i,
  );
  const architecture = countMatches(
    adv,
    /architecture|circular|dependency|coupling|layer|module|violation/i,
  );
  const testing = countMatches(adv, /test|coverage|flaky|mock|assertion|stub/i);
  const correctness =
    countMatches(adv, /bug|logic|error|broken|fail/i) + countMatches(neg, /\[Critical\]/i);
  const style = countMatches(adv, /style|convention|naming|format|whitespace|comment/i);
  const route =
    security > 0
      ? "security"
      : performance > 0
        ? "performance"
        : architecture > 0
          ? "architecture"
          : testing > 0
            ? "testing"
            : "correctness";
  return { security, performance, architecture, testing, correctness, style, route };
}

export function slugifyBranch(goal: string, issueNumber: string, prefix = "feat"): string {
  const slug = goal
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const core = issueNumber ? `issue-${issueNumber}-${slug || "work"}` : slug || "pipeline-work";
  return `${prefix}/${core}`;
}

export function extractChecklistFromPlan(planMd: string): string {
  const checks = planMd
    .split("\n")
    .filter((l) => /^\s*-\s*\[[ xX]\]/.test(l))
    .map((l) => l.trim());
  const items = checks.length > 0 ? checks : ["- [ ] Implement goal", "- [ ] Verify tests pass"];
  return `# Pipeline Tasks\n\n## Task Checklist\n${items.join("\n")}\n`;
}

export function extractDodFromPlan(planMd: string): string {
  const idx = planMd.search(/^#{1,4}\s*Definition of Done/im);
  if (idx >= 0) return `${planMd.slice(idx).trim()}\n`;
  return "## Definition of Done\n- [ ] All tests pass\n- [ ] Code reviewed\n";
}

export function compactGoal(goal: string, planMd: string, designMd: string): string {
  const planLines = planMd
    .split("\n")
    .filter((l) => l.trim())
    .slice(0, 12);
  const designHeaders = designMd.split("\n").filter((l) => /^#{1,3}\s+/.test(l));
  const out = [`# Goal\n${goal}`];
  if (planLines.length > 0) out.push(`## Plan Summary\n${planLines.join("\n")}`);
  if (designHeaders.length > 0) out.push(`## Key Design Decisions\n${designHeaders.join("\n")}`);
  return out.join("\n\n");
}

const REQUIRED_ARTIFACTS: Readonly<Record<string, readonly string[]>> = {
  plan: ["plan.md"],
  design: ["design.md", "plan.md"],
};

export function verifyStageArtifacts(
  stage: StageId,
  nonEmptyFiles: ReadonlySet<string>,
): Result<void, string> {
  const req = REQUIRED_ARTIFACTS[stage] ?? [];
  const missing = req.filter((f) => !nonEmptyFiles.has(f));
  return missing.length === 0
    ? ok(undefined)
    : err(`Stage ${stage} missing required artifacts: ${missing.join(", ")}`);
}

export function parseTemplateJson(raw: string): Result<PipelineTemplate, string> {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.stages)) {
      return err("Pipeline template must be a JSON object with a stages array");
    }
    const stages: StageDefinition[] = obj.stages
      .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null)
      .map((s) => ({
        id: String(s.id ?? "") as StageId,
        enabled: s.enabled === true,
        gate: s.gate === "approve" || s.gate === "skip" ? s.gate : "auto",
        config:
          typeof s.config === "object" && s.config !== null
            ? (s.config as Record<string, unknown>)
            : {},
      }));
    return ok({
      name: typeof obj.name === "string" ? obj.name : "unknown",
      description: typeof obj.description === "string" ? obj.description : "",
      defaults:
        typeof obj.defaults === "object" && obj.defaults !== null
          ? (obj.defaults as Record<string, unknown>)
          : {},
      stages,
      tdd: obj.tdd === true,
    });
  } catch (e) {
    return err(`Invalid pipeline template JSON: ${String(e)}`);
  }
}
