/**
 * The adversarial rounds of `compound_quality` (ADR-0053): an agent tries to break the change with
 * tests, and only a test that fails, and that a second look finds fair, sends the change back.
 */
import { err, ok } from "../../../shared/kernel/result";
import {
  type Attack,
  CONFIRM_PROMPT,
  describeAttacks,
  describeStop,
  saysValid,
} from "../domain/adversarial";
import { canBuild, repairLeft } from "../domain/pipeline-machine";
import type { PipelineState } from "../domain/pipeline-types";
import { addUsage, type StageUsage } from "../domain/stage-usage";
import { type Proven, proveAttacks } from "./pipeline-adversarial-proof";
import {
  allowance,
  askFor,
  findAttacks,
  MIN_USD,
  type Rounds,
  readRounds,
  requirements,
  roundsLeft,
  testCmdForAttacks,
  writeRounds,
} from "./pipeline-attack";
import { takeEarlyAttack } from "./pipeline-attack-early";
import type { StageContext, StageResult } from "./pipeline-stage-intake";

const CONFIRM_CAP_USD = 0.5;
/** It reads the code before it judges. With 6 turns it ran out in a large project, and a real bug passed. */
const CONFIRM_MAX_TURNS = 20;

/** The next build reads it, or a person when the run ends here. */
const sayProven = (state: PipelineState, proven: readonly Attack[]): string =>
  repairLeft(state) ? describeAttacks(proven) : describeStop(proven, state.branch, canBuild(state));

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
      maxTurns: CONFIRM_MAX_TURNS,
      maxBudgetUsd: CONFIRM_CAP_USD,
    });
    usage = addUsage(usage, res.ok ? res.value.usage : res.error.usage);
    if (res.ok && saysValid(res.value.summary)) fair.push(attack);
    else {
      const why = res.ok
        ? "the test may be wrong"
        : `nobody judged the test (${res.error.message})`;
      ctx.emit(`  \u25cb Not blocking, ${why}: ${attack.claim}`);
    }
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
  const early = await takeEarlyAttack(state, ctx);
  const capUsd = early ? 0 : await allowance(state, ctx);
  if (!early && capUsd < MIN_USD) {
    ctx.emit("  \u25cb No adversarial round: too little of the budget is left");
    return ok({});
  }
  const round = before.rounds + 1;
  ctx.emit(`  Adversarial round ${round}: an agent tries to break the change`);
  const found = early ?? (await findAttacks(state, diff, capUsd, ctx));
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
    ctx.emit(`  \u2713 The change holds: ${how}`);
    return ok(spent);
  }
  await writeRounds({ ...before, rounds: round, tests: [...before.tests, ...fair] }, ctx);
  return err({ kind: "failed", message: sayProven(state, fair), usage: spent });
}

/** Runs when the template sets `compound_quality.adversarial`, at most `max_cycles` times in a run. */
export async function runAdversarialRound(
  state: PipelineState,
  diff: string,
  ctx: StageContext,
): Promise<StageResult> {
  const testCmd = await testCmdForAttacks(state, diff, ctx);
  if (testCmd === null) return ok({});
  if (testCmd === "") {
    ctx.emit(
      "  \u25cb No adversarial round: it needs a test command and a change without symlinks",
    );
    return ok({});
  }
  const before = await readRounds(state, ctx);
  const still = await proveAttacks(before.tests, testCmd, true, ctx);
  if (still.length > 0) {
    const message = sayProven(
      state,
      still.map((p) => p.attack),
    );
    return err({ kind: "failed", message });
  }
  if (!roundsLeft(state, before)) return ok({});
  return attackOnce(state, diff, testCmd, before, ctx);
}
