/**
 * The first question of an adversarial round, asked while the reviewers read (ADR-0092). Both only
 * read the same commit, so the run waits for the slower one and not for both. The round itself stays
 * where it was: it takes the answer only when the change is still the one that was asked about.
 */
import type { Result } from "../../../shared/kernel/result";
import { shouldSkipStage } from "../domain/pipeline-machine";
import type { PipelineState } from "../domain/pipeline-types";
import { stageFlag } from "../domain/stage-settings";
import { alsoSpent, type StageFailure, type StageUsage } from "../domain/stage-usage";
import {
  allowance,
  type Found,
  findAttacks,
  MIN_USD,
  readAnswer,
  readRounds,
  roundsLeft,
  testCmdForAttacks,
} from "./pipeline-attack";
import { readWholeDiff } from "./pipeline-empty-build";
import type { StageContext, StageOutcome } from "./pipeline-stage-intake";
import { tryJsonObject } from "./pipeline-stage-pcc";

const fileOf = (ctx: StageContext) =>
  `${ctx.repoRoot}/.claude/pipeline-artifacts/adversarial-early.json`;

const comesLater = (state: PipelineState): boolean =>
  stageFlag(state, "compound_quality", "adversarial") &&
  state.stages.some((s) => s.id === "compound_quality" && s.enabled) &&
  shouldSkipStage("compound_quality", state) === null;

/** Asks the attacker and keeps the answer; what it cost, or nothing when no round will come. */
async function attackEarly(state: PipelineState, ctx: StageContext): Promise<StageUsage> {
  if (!comesLater(state) || !roundsLeft(state, await readRounds(state, ctx))) return {};
  const [head, diff] = await Promise.all([
    ctx.ports.git.headSha(ctx.repoRoot),
    readWholeDiff(state, ctx),
  ]);
  if (!head.ok || !diff.ok || !(await testCmdForAttacks(state, diff.value, ctx))) return {};
  const capUsd = await allowance(state, ctx);
  if (capUsd < MIN_USD) return {};
  ctx.emit("  An agent looks for faults of the change beside the review");
  const { attacks, answer, usage } = await findAttacks(state, diff.value, capUsd, ctx);
  // Without an answer the round asks again in its own time.
  if (attacks) {
    const kept = { runId: state.runId, head: head.value, answer };
    await ctx.ports.artifacts.write(fileOf(ctx), `${JSON.stringify(kept)}\n`);
  }
  return usage;
}

/** Runs the review with the attacker beside it, and counts what both spent. */
export async function besideAttack(
  state: PipelineState,
  ctx: StageContext,
  review: () => Promise<Result<StageOutcome, StageFailure>>,
): Promise<Result<StageOutcome, StageFailure>> {
  const [reviewed, spent] = await Promise.all([review(), attackEarly(state, ctx)]);
  return alsoSpent(reviewed, spent);
}

/** What the attacker said about exactly this commit in this run, or null. Its cost is already counted. */
export async function takeEarlyAttack(
  state: PipelineState,
  ctx: StageContext,
): Promise<Found | null> {
  const [head, raw] = await Promise.all([
    ctx.ports.git.headSha(ctx.repoRoot),
    ctx.ports.artifacts.read(fileOf(ctx)),
  ]);
  const kept = tryJsonObject(raw.ok ? raw.value : undefined);
  if (!head.ok || kept?.runId !== state.runId || kept.head !== head.value) return null;
  return typeof kept.answer === "string" ? readAnswer(kept.answer) : null;
}
