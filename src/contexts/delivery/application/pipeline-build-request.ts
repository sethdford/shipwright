import { renderPersonNotes } from "../domain/person-notes";
import { compactGoal } from "../domain/pipeline-machine";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageModel } from "../domain/stage-settings";
import type { PipelineBuildLoopRequest } from "../pipeline-ports";
import { loadCegarRepairDirective } from "./pipeline-cegar-directive";
import { provenFacts } from "./pipeline-repo-facts";
import { loopCostCap } from "./pipeline-run-budget";
import type { PreparedAcceptance } from "./pipeline-stage-acceptance";
import { loadGroundingContext, resolveTeamPlan, type StageContext } from "./pipeline-stage-intake";

/** An agent that did not know these had its whole patch refused for one line in a record (#9396). */
export async function protectedNote(ctx: StageContext): Promise<string> {
  const paths = (await ctx.ports.handoff.protectedPaths?.()) ?? [];
  if (paths.length === 0) return "";
  return [
    "## Files that only a person changes",
    "A patch that changes one of these is refused, whatever else it holds, and whatever the repository's own guide asks for. Leave them as they are, and name in your last message the change that a person should make there:",
    ...paths.map((p) => `- ${p}`),
  ].join("\n");
}

async function composeBuildGoal(
  state: PipelineState,
  ctx: StageContext,
  acceptanceBrief: string,
): Promise<string> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const [planRes, designRes, grounding, diff, untouchable, facts] = await Promise.all([
    ctx.ports.artifacts.read(`${artDir}/plan.md`),
    ctx.ports.artifacts.read(`${artDir}/design.md`),
    loadGroundingContext(state, ctx),
    ctx.ports.git.diffText ? ctx.ports.git.diffText(ctx.repoRoot, state.baseBranch) : "",
    protectedNote(ctx),
    provenFacts(state, ctx),
  ]);
  const cegar = await loadCegarRepairDirective(artDir, diff, (p) => ctx.ports.artifacts.read(p));
  const base = compactGoal(
    state.goal,
    planRes.ok ? planRes.value : "",
    designRes.ok ? designRes.value : "",
  );
  const parts = [base];
  if (state.issueBody.trim()) parts.push(`## Issue Requirements\n${state.issueBody.trim()}`);
  if (facts?.note) parts.push(facts.note);
  if (state.personNotes) parts.push(renderPersonNotes(state.personNotes));
  if (grounding.trim()) parts.push(`## Grounding & Governance\n${grounding.trim().slice(0, 4000)}`);
  if (state.lastError) parts.push(`## Required Fixes From Prior Gate\n${state.lastError}`);
  if (cegar) parts.push(cegar);
  if (acceptanceBrief) parts.push(acceptanceBrief);
  if (untouchable) parts.push(untouchable);
  return parts.join("\n\n");
}

export interface BuildContext {
  readonly baseSha: string;
  readonly testCmd: string;
  readonly goal: string;
  readonly fastCmd?: string;
  readonly lockedTests: readonly string[];
  /** The lock of those tests. Not for the workers of a task DAG: one task cannot pass them alone. */
  readonly lockFile?: string;
}

export async function createBuildContext(
  state: PipelineState,
  ctx: StageContext,
  baseSha: string,
  testCmd: string,
  locked: PreparedAcceptance,
): Promise<BuildContext> {
  // The fast command is picked from the branch's changed files. Before the first build those are
  // only the locked tests, which say nothing about what the change will affect.
  const pickFast = !ctx.opts.fastTestCmd && (locked.tests.length === 0 || state.selfHealCount > 0);
  const [goal, fastCmd] = await Promise.all([
    composeBuildGoal(state, ctx, locked.brief),
    pickFast
      ? ctx.ports.intelligence?.selectFastTestCmd?.(ctx.repoRoot, state.baseBranch)
      : undefined,
  ]);
  const { tests: lockedTests, lockFile } = locked;
  return { baseSha, testCmd, goal, fastCmd, lockedTests, lockFile };
}

export async function buildLoopRequest(
  state: PipelineState,
  ctx: StageContext,
  agentDir: string,
  b: BuildContext,
): Promise<PipelineBuildLoopRequest> {
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "builder");
  const dodPath = `${ctx.repoRoot}/.claude/pipeline-artifacts/dod.md`;
  const hasDod = await ctx.ports.artifacts.exists(dodPath);
  const effort = ctx.opts.effort || role?.effort;
  const fastTestCmd = ctx.opts.fastTestCmd || b.fastCmd;
  const buildCfg = state.stages.find((s) => s.id === "build")?.config;
  const rawMaxMin = Number(buildCfg?.max_minutes);
  const maxMinutes = Number.isFinite(rawMaxMin) && rawMaxMin > 0 ? rawMaxMin : undefined;
  const auditAgent = buildCfg?.audit_agent !== false && !ctx.opts.noGithub;
  return {
    repoDir: agentDir,
    goal: b.goal,
    testCmd: b.testCmd,
    ...(fastTestCmd ? { fastTestCmd } : {}),
    maxIterations: ctx.opts.maxIterations ?? stageCount(state, "build", "max_iterations", 20),
    ...(maxMinutes ? { maxMinutes } : {}),
    model: stageModel(state, "build", ctx.opts.model, role?.model),
    ...(ctx.opts.fallbackModel ? { fallbackModel: ctx.opts.fallbackModel } : {}),
    ...(effort ? { effort } : {}),
    ...(hasDod ? { dodPath } : {}),
    local: ctx.opts.noGithub,
    ...(auditAgent ? { auditAgent: true } : {}),
    ...loopCostCap(state, ctx),
    issueNumber: state.issueNumber,
    ...(b.lockedTests.length > 0 ? { lockedTests: b.lockedTests } : {}),
    ...(b.lockFile ? { lockFile: b.lockFile } : {}),
    lessonRun: { repoRoot: ctx.repoRoot, runId: state.runId },
  };
}
