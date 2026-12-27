/** What an adversarial round asks for, what it may spend, and what the rounds before it found (ADR-0053). */
import { ATTACK_PROMPT, type Attack, parseAttacks } from "../domain/adversarial";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageFlag, stageModel } from "../domain/stage-settings";
import type { StageUsage } from "../domain/stage-usage";
import { spentToday } from "./pipeline-budget-gate";
import { budgetOf } from "./pipeline-run-budget";
import { resolveTeamPlan, type StageContext } from "./pipeline-stage-intake";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";

const ROUND_CAP_USD = 2;
export const MIN_USD = 0.25;
const TIMEOUT_MS = 600_000;

/** What earlier rounds of this run found. The tests are run again after each repair. */
export interface Rounds {
  readonly runId: string;
  readonly rounds: number;
  readonly tests: readonly Attack[];
}

const fileOf = (ctx: StageContext) =>
  `${ctx.repoRoot}/.claude/pipeline-artifacts/adversarial-rounds.json`;

export async function readRounds(state: PipelineState, ctx: StageContext): Promise<Rounds> {
  const none = { runId: state.runId, rounds: 0, tests: [] };
  const raw = await ctx.ports.artifacts.read(fileOf(ctx));
  if (!raw.ok) return none;
  try {
    const seen = JSON.parse(raw.value) as Partial<Rounds>;
    return seen.runId === state.runId && Array.isArray(seen.tests) ? { ...none, ...seen } : none;
  } catch {
    return none;
  }
}

export const writeRounds = (r: Rounds, ctx: StageContext) =>
  ctx.ports.artifacts.write(fileOf(ctx), `${JSON.stringify(r, null, 2)}\n`);

export const roundsLeft = (state: PipelineState, { rounds }: Rounds): boolean =>
  rounds < stageCount(state, "compound_quality", "max_cycles", 1);

/** The command that runs a round's tests; "" when none can run, null when the template wants no rounds. */
export async function testCmdForAttacks(
  state: PipelineState,
  diff: string,
  ctx: StageContext,
): Promise<string | null> {
  if (!stageFlag(state, "compound_quality", "adversarial")) return null;
  // A symlink could lead a write out of the throwaway copy.
  if (/^(?:new|old|new file|deleted file) mode 120000$/m.test(diff)) return "";
  return (state.lastTestCommand || (await resolvePipelineTestCmd(state, ctx))).trim();
}

/** What this round may spend: half of what is left, so that the run does not have to wait for a person. */
export async function allowance(state: PipelineState, ctx: StageContext): Promise<number> {
  if (await spentToday(ctx)) return 0;
  const { spent, limit } = budgetOf(state, ctx);
  return Math.min(ROUND_CAP_USD, (limit - spent) / 2);
}

export function askFor(state: PipelineState, ctx: StageContext) {
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "evaluator");
  return {
    cwd: ctx.repoRoot,
    // The base's own instructions: the change must not be able to steer its attacker (#8673).
    memoryRef: state.baseBranch,
    model: stageModel(state, "compound_quality", ctx.opts.model, role?.model),
    effort: role?.effort ?? ("high" as const),
    timeoutMs: TIMEOUT_MS,
  };
}

export const requirements = (state: PipelineState): string =>
  `Goal: ${state.goal}\n\nRequirements:\n${state.issueBody || "(only the goal)"}`;

export interface Found {
  readonly attacks: readonly Attack[] | null;
  /** The attacker's own words, from which the attacks were read. */
  readonly answer: string;
  readonly usage: StageUsage;
  /** Why there are none, when `attacks` is null. */
  readonly why: string;
}

export const readAnswer = (answer: string): Found => ({
  attacks: parseAttacks(answer),
  answer,
  usage: {},
  why: "the answer holds no list of tests",
});

export async function findAttacks(
  state: PipelineState,
  diff: string,
  capUsd: number,
  ctx: StageContext,
): Promise<Found> {
  const res = await ctx.ports.agent.runTask({
    ...askFor(state, ctx),
    prompt: ATTACK_PROMPT,
    data: `${requirements(state)}\n\nDiff:\n${diff}`,
    allowedTools: ["Read", "Glob", "Grep"],
    maxTurns: 20,
    maxBudgetUsd: capUsd,
  });
  if (!res.ok) {
    return { attacks: null, answer: "", usage: res.error.usage ?? {}, why: res.error.message };
  }
  return { ...readAnswer(res.value.summary), usage: res.value.usage ?? {} };
}
