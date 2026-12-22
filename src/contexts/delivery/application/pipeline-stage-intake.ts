import { type FenceToken, idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { DOMAIN_VERSION, slugifyBranch, TEMPLATE_VERSION } from "../domain/pipeline-machine";
import type {
  PipelineStartOptions,
  PipelineState,
  PipelineTemplate,
  RouteChoice,
  StageId,
  StageStatus,
} from "../domain/pipeline-types";
import type { StageFailure, StageUsage } from "../domain/stage-usage";
import { planTeam, renderTeamPlanMarkdown } from "../domain/team-planner";
import type { PipelinePorts, PipelineRouteAdvice } from "../pipeline-ports";
import { explorePlanHint } from "./explorer";
import { openBranch } from "./pipeline-branch";
import { recallLessons } from "./pipeline-lessons";

export interface StageContext {
  readonly repoRoot: string;
  readonly opts: PipelineStartOptions;
  readonly fence: FenceToken;
  readonly ports: PipelinePorts;
  readonly emit: (line: string) => void;
}

export interface StageOutcome extends StageUsage {
  readonly updates?: Partial<PipelineState>;
  /** The stage did its checks and stops for a person: the run waits for `pipeline approve <stage>`. */
  readonly needsApproval?: boolean;
}

export type StageResult = Result<StageOutcome, StageFailure>;

const parseLabels = (raw: string): string[] =>
  raw
    ? raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

const INITIAL_DEFAULTS = {
  issueBody: "",
  routeDecisionId: "",
  teamTopology: "",
  status: "pending" as const,
  currentStage: "" as const,
  selfHealCount: 0,
  backtrackCount: 0,
  maxBacktracks: 1,
  reassessmentSkips: [] as readonly StageId[],
  prUrl: "",
  lastError: "",
  lastTestCommand: "",
  testsPassed: false,
  reviewApproved: false,
  appProofStatus: "skipped" as const,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
};

export function buildInitialState(
  runId: string,
  template: PipelineTemplate,
  opts: PipelineStartOptions,
  preCompleted: Readonly<Record<string, StageStatus>>,
  branch: string,
): PipelineState {
  const stageStatuses: Record<string, StageStatus> = { ...preCompleted };
  for (const id of opts.completedStages) stageStatuses[id] = "complete";
  return {
    ...INITIAL_DEFAULTS,
    runId,
    templateName: template.name,
    templateVersion: TEMPLATE_VERSION,
    domainVersion: DOMAIN_VERSION,
    goal: opts.goal,
    issueNumber: opts.issueNumber,
    issueLabels: parseLabels(opts.labels),
    complexity: opts.complexity,
    templateDefaults: template.defaults,
    branch,
    baseBranch: opts.baseBranch,
    stages: template.stages,
    stageStatuses,
    skipGates: opts.skipGates || opts.headless || opts.ciMode,
    maxSelfHeal: opts.selfHealRetries,
  };
}

async function fetchIssueDetails(
  state: PipelineState,
  ctx: StageContext,
): Promise<{
  readonly goal: string;
  readonly body: string;
  readonly labels: string[];
  readonly closed: boolean;
}> {
  let closed = false;
  let goal = state.goal;
  let body = state.issueBody;
  let labels = [...state.issueLabels];
  if (state.issueNumber && !ctx.opts.noGithub && (await ctx.ports.githubReader.isAvailable())) {
    const issue = await ctx.ports.githubReader.getIssue(Number(state.issueNumber));
    if (issue.ok) {
      closed = issue.value.state === "closed";
      goal = goal || issue.value.title;
      body = body || issue.value.body;
      labels = [...new Set([...labels, ...issue.value.labels])];
      ctx.emit(`  Fetched Issue #${issue.value.number}: ${issue.value.title}`);
    }
  }
  return { goal, body, labels, closed };
}

/** The run's team. Every stage gets the same one, because the router's choice is kept in the state. */
export function resolveTeamPlan(
  state: PipelineState,
  ctx: StageContext,
): ReturnType<typeof planTeam> {
  const { route } = state;
  const attempts = Math.max(route?.attempts ?? 0, ctx.opts.agents > 1 ? ctx.opts.agents : 0);
  return planTeam({
    tier: route?.tier,
    complexity: state.complexity,
    labels: state.issueLabels,
    requestedAgents: ctx.opts.agents,
    modelOverride: ctx.opts.model || undefined,
    effortOverride: ctx.opts.effort || undefined,
    ...(attempts > 0 ? { routeAttempts: Math.min(attempts, 3) } : {}),
    ...(route ? { budgetUsd: route.budgetUsd } : {}),
  });
}

async function sizeAndPlanTeam(
  goal: string,
  body: string,
  labels: readonly string[],
  state: PipelineState,
  ctx: StageContext,
): Promise<{
  readonly advice: PipelineRouteAdvice | null;
  readonly route: RouteChoice | undefined;
  readonly team: ReturnType<typeof planTeam>;
}> {
  const num = state.issueNumber ? Number(state.issueNumber) : undefined;
  const routeRes = ctx.ports.intelligence?.routeWork
    ? await ctx.ports.intelligence.routeWork({
        title: goal,
        body,
        labels,
        ...(num !== undefined && Number.isFinite(num) ? { issueNumber: num } : {}),
      })
    : null;
  const advice = routeRes?.ok ? routeRes.value : null;
  const route = advice?.applies
    ? { tier: advice.tier, attempts: advice.attempts, budgetUsd: advice.budgetUsd }
    : undefined;
  const team = resolveTeamPlan({ ...state, issueLabels: labels, route }, ctx);
  return { advice, route, team };
}

async function writeIntakeArtifacts(
  state: PipelineState,
  goal: string,
  body: string,
  labels: readonly string[],
  branch: string,
  advice: PipelineRouteAdvice | null,
  team: ReturnType<typeof planTeam>,
  ctx: StageContext,
): Promise<void> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const intakeJson = JSON.stringify(
    {
      goal,
      issue: state.issueNumber || null,
      issue_body_chars: body.length,
      labels,
      branch,
      base_branch: state.baseBranch,
      complexity: state.complexity,
      route_decision_id: advice?.decisionId ?? null,
      route_applied: advice?.applies ?? false,
      tier: team.tier,
      team_topology: team.topology,
      team_roles: team.roles.map((r) => ({ role: r.role, model: r.model, effort: r.effort })),
    },
    null,
    2,
  );
  await Promise.all([
    ctx.ports.artifacts.write(`${artDir}/intake.json`, intakeJson),
    ctx.ports.artifacts.write(`${artDir}/team-plan.md`, renderTeamPlanMarkdown(team)),
  ]);
}

// A closed issue is done or dropped: running agents on it only burns budget (#9060 runs 3-6).
const closedIssueError = (issue: string): AdapterError => ({
  kind: "failed",
  message: `issue #${issue} is closed; not starting a pipeline (reopen it to run)`,
});

/** Every later gate compares with the base branch, and against a missing one a change reads as empty. */
async function requireBase(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<void, AdapterError>> {
  const { git } = ctx.ports;
  if (!git.resolveBase || (await git.resolveBase(ctx.repoRoot, state.baseBranch))) {
    return ok(undefined);
  }
  const message = `base branch "${state.baseBranch}" does not exist here or on origin; name yours with --base`;
  return err({ kind: "failed", message });
}

export async function runIntake(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const { goal, body, labels, closed } = await fetchIssueDetails(state, ctx);
  if (closed) return err(closedIssueError(state.issueNumber));
  const gate = ctx.ports.intelligence?.gateUntrusted([goal, body], labels);
  if (gate && !gate.allowed) {
    return err({ kind: "failed", message: gate.reason ?? "untrusted input refused" });
  }
  const base = await requireBase(state, ctx);
  if (!base.ok) return base;
  const branch = state.branch || slugifyBranch(goal, state.issueNumber);
  const current = await ctx.ports.git.currentBranch(ctx.repoRoot);
  if (current.ok && current.value !== branch) {
    const checked = await openBranch(ctx, branch, state.baseBranch);
    if (!checked.ok) return checked;
  }
  const { advice, route, team } = await sizeAndPlanTeam(goal, body, labels, state, ctx);
  await writeIntakeArtifacts(state, goal, body, labels, branch, advice, team, ctx);
  if (state.issueNumber && !ctx.opts.noGithub && !ctx.opts.noGithubLabel) {
    const key = idempotencyKey("pipeline", state.runId, "intake-label", state.issueNumber);
    await ctx.ports.githubWriter.editIssueLabels(ctx.fence, key, Number(state.issueNumber), [
      "in-progress",
    ]);
  }
  ctx.emit(`  Team Plan: ${team.rationale}`);
  return ok({
    updates: {
      goal,
      issueBody: body,
      issueLabels: labels,
      branch,
      routeDecisionId: advice?.decisionId ?? "",
      route,
      teamTopology: team.topology,
    },
  });
}

/** Lessons from earlier runs, the governance brief and the repo brief. Readers cut the end. */
export async function loadGroundingContext(
  state: PipelineState,
  ctx: StageContext,
): Promise<string> {
  const intel = ctx.ports.intelligence;
  const query = `${state.goal}\n${state.issueBody}`;
  const [lessons, gov, repo] = await Promise.all([
    recallLessons(state, ctx),
    intel?.loadGovernanceBrief ? intel.loadGovernanceBrief(ctx.repoRoot, state.baseBranch) : "",
    intel?.loadRepoBrief ? intel.loadRepoBrief(ctx.repoRoot, query) : "",
  ]);
  return [lessons, gov, repo].filter((s) => s.trim().length > 0).join("\n\n");
}

/** The grounding for the plan stage, with a cheap explorer's note when the repo brief found no files. */
export async function loadPlanGrounding(
  state: PipelineState,
  ctx: StageContext,
): Promise<{ readonly text: string; readonly usage: StageUsage }> {
  const base = await loadGroundingContext(state, ctx);
  const hint = await explorePlanHint(
    ctx.repoRoot,
    `${state.goal}\n${state.issueBody}`,
    base,
    ctx.ports.agent,
    state.baseBranch,
    Boolean(ctx.ports.intelligence?.loadRepoBrief) && !ctx.opts.noGithub,
  );
  const text = [base, hint.note].filter((s) => s.trim().length > 0).join("\n\n");
  return { text, usage: { costUsd: hint.costUsd } };
}
