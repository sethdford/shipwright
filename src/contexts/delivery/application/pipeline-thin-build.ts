/**
 * The thin build (ADR-0098): one agent session, with the task and a shell, as a person would start it.
 * No loop, no plan, no brief. Whether the work is right is asked outside it, by the stages that follow.
 */
import { ok, type Result } from "../../../shared/kernel/result";
import { detectSecretLeak, evaluateDeletionBlastRadius } from "../domain/loop-state";
import { renderPersonNotes } from "../domain/person-notes";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageFlag, stageModel } from "../domain/stage-settings";
import { agentFailed, type StageFailure, stoppedAtLimit } from "../domain/stage-usage";
import type { PatchFile } from "../patch-handoff-port";
import type { PipelineBuildLoopOutput } from "../pipeline-ports";
import { type BuildContext, protectedNote } from "./pipeline-build-request";
import { recallLessons } from "./pipeline-lessons";
import { provenFacts } from "./pipeline-repo-facts";
import { loopCostCap } from "./pipeline-run-budget";
import { resolveTeamPlan, type StageContext } from "./pipeline-stage-intake";
import { BUILDER_TOOLS } from "./prompts";

/** Far above what a task needs: the time and the budget are the limits, not the number of steps. */
const MAX_TURNS = 400;
const DEFAULT_MINUTES = 60;
const DEFAULT_USD = 10;

export const isThin = (state: PipelineState): boolean => stageFlag(state, "build", "thin");

const PROMPT = [
  "Solve the task in the data below in this repository.",
  "Read the code it touches first. Change what the task needs and nothing else, in the style that is there.",
  "Add or update tests that fail without your change. Never delete, skip or weaken a test to get past it.",
  "Run the tests that your change can affect, and go on until they pass.",
  "Your shell has no network. Leave the work in the working tree or in local commits.",
  "When you are done, say in two sentences what you changed and why.",
].join("\n");

/** The plan, when the template has that stage: so one stage at a time can be added and measured. */
async function planOf(state: PipelineState, ctx: StageContext): Promise<string> {
  if (!state.stages.some((s) => s.id === "plan" && s.enabled)) return "";
  const plan = await ctx.ports.artifacts.read(`${ctx.repoRoot}/.claude/pipeline-artifacts/plan.md`);
  return plan.ok ? `## Plan\n${plan.value}` : "";
}

const LOCKED = "## Locked Tests\nThe change must pass these tests, and must not alter them:";
const lockedNote = (tests: readonly string[]): string =>
  tests.length === 0 ? "" : [LOCKED, ...tests.map((t) => `- ${t}`)].join("\n");

async function taskText(state: PipelineState, ctx: StageContext, b: BuildContext): Promise<string> {
  const [lessons, untouchable, plan, facts] = await Promise.all([
    recallLessons(state, ctx),
    protectedNote(ctx),
    planOf(state, ctx),
    provenFacts(state, ctx),
  ]);
  const again = state.lastError
    ? `## Your Earlier Change Failed A Check\nWhat landed of it is committed on this branch (compare with ${state.baseBranch}). What the check said:\n${state.lastError}`
    : "";
  return [
    `## Task\n${state.goal}`,
    state.issueBody.trim(),
    state.personNotes ? renderPersonNotes(state.personNotes) : "",
    plan,
    b.testCmd.trim() ? `## Tests\nThe whole suite runs with: ${b.testCmd}` : "",
    facts?.note ?? "",
    lockedNote(b.lockedTests),
    again,
    lessons,
    untouchable,
  ]
    .filter((part) => part.trim())
    .join("\n\n");
}

/** The agent's last words, on the line where the pipeline looks for them (lessons, evidence). */
const said = (words: string): string => `  Agent: ok — ${words.replace(/\s+/g, " ").trim()}`;

/** Lets the agent work in `dir`. One that ran out of time or money leaves work that can still be judged. */
export async function buildThin(
  state: PipelineState,
  ctx: StageContext,
  dir: string,
  b: BuildContext,
): Promise<Result<PipelineBuildLoopOutput, StageFailure>> {
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "builder");
  const task = await ctx.ports.agent.runTask({
    prompt: PROMPT,
    data: await taskText(state, ctx, b),
    cwd: dir,
    model: stageModel(state, "build", ctx.opts.model, role?.model),
    effort: role?.effort ?? "high",
    allowedTools: BUILDER_TOOLS,
    maxTurns: MAX_TURNS,
    maxBudgetUsd: loopCostCap(state, ctx).maxCostUsd ?? DEFAULT_USD,
    timeoutMs: stageCount(state, "build", "max_minutes", DEFAULT_MINUTES) * 60_000,
  });
  if (task.ok) return ok({ output: said(task.value.summary), ...task.value.usage });
  const { kind, message, usage } = task.error;
  if (!stoppedAtLimit(kind) && kind !== "timeout") return agentFailed(task.error);
  ctx.emit(`  ⚠ The agent was stopped (${message}); its work so far is judged as it stands`);
  return ok({ output: message, ...usage });
}

/** What the build loop asks of every change, asked before it lands: a secret must not reach a commit. */
const refuseUnsafePatch = (goal: string) => (_files: readonly PatchFile[], patch: string) => {
  const blast = evaluateDeletionBlastRadius(patch, goal);
  const why = [
    ...detectSecretLeak(patch),
    ...(blast.blocked && blast.reason ? [blast.reason] : []),
  ];
  return why.length > 0 ? `the change is refused: ${why.join("; ")}` : null;
};

/** Undefined for the build loop, which has asked it in each of its rounds. */
export const refusalFor = (state: PipelineState) =>
  isThin(state) ? refuseUnsafePatch(state.goal) : undefined;
