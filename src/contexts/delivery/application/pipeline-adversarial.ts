/**
 * The adversarial rounds of `compound_quality` (ADR-0053): an agent tries to break the change with
 * tests, and only a test that fails, and that a second look finds fair, sends the change back.
 */
import { err, ok } from "../../../shared/kernel/result";
import {
  ATTACK_PROMPT,
  type Attack,
  CONFIRM_PROMPT,
  describeAttacks,
  parseAttacks,
  saysValid,
} from "../domain/adversarial";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageFlag, stageModel } from "../domain/stage-settings";
import { addUsage, type StageUsage } from "../domain/stage-usage";
import { type Proven, proveAttacks } from "./pipeline-adversarial-proof";
import { spentToday } from "./pipeline-budget-gate";
import { budgetOf } from "./pipeline-run-budget";
import { resolveTeamPlan, type StageContext, type StageResult } from "./pipeline-stage-intake";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";

const ROUND_CAP_USD = 2;
const MIN_USD = 0.25;
const CONFIRM_CAP_USD = 0.5;
const TIMEOUT_MS = 600_000;

/** What earlier rounds of this run found. The tests are run again after each repair. */
interface Rounds {
  readonly runId: string;
  readonly rounds: number;
  readonly tests: readonly Attack[];
}

const fileOf = (ctx: StageContext) =>
  `${ctx.repoRoot}/.claude/pipeline-artifacts/adversarial-rounds.json`;

async function readRounds(state: PipelineState, ctx: StageContext): Promise<Rounds> {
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

const writeRounds = (r: Rounds, ctx: StageContext) =>
  ctx.ports.artifacts.write(fileOf(ctx), `${JSON.stringify(r, null, 2)}\n`);

/** What this round may spend: half of what is left, so that the run does not have to wait for a person. */
async function allowance(state: PipelineState, ctx: StageContext): Promise<number> {
  if (await spentToday(ctx)) return 0;
  const { spent, limit } = budgetOf(state, ctx);
  return Math.min(ROUND_CAP_USD, (limit - spent) / 2);
}

function askFor(state: PipelineState, ctx: StageContext) {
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

const requirements = (state: PipelineState): string =>
  `Goal: ${state.goal}\n\nRequirements:\n${state.issueBody || "(only the goal)"}`;

async function findAttacks(state: PipelineState, diff: string, capUsd: number, ctx: StageContext) {
  const res = await ctx.ports.agent.runTask({
    ...askFor(state, ctx),
    prompt: ATTACK_PROMPT,
    data: `${requirements(state)}\n\nDiff:\n${diff}`,
    allowedTools: ["Read", "Glob", "Grep"],
    maxTurns: 20,
    maxBudgetUsd: capUsd,
  });
  if (!res.ok) return { attacks: null, usage: res.error.usage, why: res.error.message };
  const attacks = parseAttacks(res.value.summary);
  return { attacks, usage: res.value.usage, why: "the answer holds no list of tests" };
}

/** A second look at each failing test: a wrong test must not send good work back. */
async function confirm(
  state: PipelineState,
  diff: string,
  proven: readonly Proven[],
  ctx: StageContext,
) {
  const fair: Attack[] = [];
  let usage: StageUsage = {};
  for (const { attack, output } of proven) {
    const test = `Claim: ${attack.claim}\n\nTest ${attack.path}:\n${attack.content}`;
    const res = await ctx.ports.agent.runTask({
      ...askFor(state, ctx),
      prompt: CONFIRM_PROMPT,
      data: `${requirements(state)}\n\n${test}\n\nOutput:\n${output}\n\nDiff:\n${diff}`,
      allowedTools: ["Read", "Glob", "Grep"],
      maxTurns: 6,
      maxBudgetUsd: CONFIRM_CAP_USD,
    });
    usage = addUsage(usage, res.ok ? res.value.usage : res.error.usage);
    if (res.ok && saysValid(res.value.summary)) fair.push(attack);
    else ctx.emit(`  \u25cb Not blocking, the test may be wrong: ${attack.claim}`);
  }
  return { fair, usage };
}

async function attackOnce(
  state: PipelineState,
  diff: string,
  testCmd: string,
  before: Rounds,
  ctx: StageContext,
): Promise<StageResult> {
  const capUsd = await allowance(state, ctx);
  if (capUsd < MIN_USD) {
    ctx.emit("  \u25cb No adversarial round: too little of the budget is left");
    return ok({});
  }
  const round = before.rounds + 1;
  ctx.emit(`  Adversarial round ${round}: an agent tries to break the change`);
  const found = await findAttacks(state, diff, capUsd, ctx);
  await writeRounds({ ...before, rounds: round }, ctx);
  if (!found.attacks) {
    ctx.emit(`  \u26a0 The round gave no result, and does not block: ${found.why}`);
    return ok(addUsage(found.usage, {}));
  }
  const proven = await proveAttacks(found.attacks, testCmd, false, ctx);
  const { fair, usage } = await confirm(state, diff, proven, ctx);
  const spent = addUsage(found.usage, usage);
  if (fair.length === 0) {
    const tried = found.attacks.length;
    const how =
      tried === 0 ? "the agent found nothing to test" : `${tried} test(s) tried against it`;
    ctx.emit(`    \u2713 The change holds: ${how}`);
    return ok(spent);
  }
  await writeRounds({ ...before, rounds: round, tests: [...before.tests, ...fair] }, ctx);
  return err({ kind: "failed", message: describeAttacks(fair), usage: spent });
}

/** Runs when the template sets `compound_quality.adversarial`, at most `max_cycles` times in a run. */
export async function runAdversarialRound(
  state: PipelineState,
  diff: string,
  ctx: StageContext,
): Promise<StageResult> {
  if (!stageFlag(state, "compound_quality", "adversarial")) return ok({});
  const testCmd = state.lastTestCommand || (await resolvePipelineTestCmd(state, ctx));
  // A symlink could lead a write out of the throwaway copy.
  if (!testCmd.trim() || /^(?:new|old|new file|deleted file) mode 120000$/m.test(diff)) {
    ctx.emit(
      "  \u25cb No adversarial round: it needs a test command and a change without symlinks",
    );
    return ok({});
  }
  const before = await readRounds(state, ctx);
  const still = await proveAttacks(before.tests, testCmd, true, ctx);
  if (still.length > 0) {
    return err({ kind: "failed", message: describeAttacks(still.map((p) => p.attack)) });
  }
  if (before.rounds >= stageCount(state, "compound_quality", "max_cycles", 1)) return ok({});
  return attackOnce(state, diff, testCmd, before, ctx);
}
