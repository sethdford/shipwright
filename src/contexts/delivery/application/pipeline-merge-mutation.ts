/**
 * Mutation score of the change under review, for the merge rule (ADR-0047). It makes small wrong
 * versions of the changed lines in a disposable clone and counts how many the tests catch. A run that
 * could not finish gives no score: half a measurement is not evidence.
 */
import {
  applyMutantToContent,
  generateMutantsForFile,
  isMutableSourceFile,
  type MutantSpec,
  parseChangedLinesByFile,
} from "../../quality";
import { isDocOrTest } from "../domain/proof-attestation";
import type { ProofMutationSummary } from "../domain/proof-receipt";
import type { StageContext } from "./pipeline-stage-intake";

const MAX_MUTANTS = 20;
/** The merge rule's bar; below it the run stops early, since the score can no longer pass. */
export const MIN_KILL_PCT = 80;
const TIME_BUDGET_MS = 1_800_000;

export interface MutationEvidence {
  readonly summary?: ProofMutationSummary;
  /** Why there is no score, or what the tests missed. */
  readonly note: string;
}

const noScore = (note: string): MutationEvidence => ({ note });

async function planMutants(
  clone: string,
  diff: string,
  ctx: StageContext,
): Promise<readonly MutantSpec[]> {
  const out: MutantSpec[] = [];
  for (const [file, lines] of parseChangedLinesByFile(diff)) {
    const body = await ctx.ports.artifacts.read(`${clone}/${file}`);
    if (!body.ok) continue;
    out.push(...generateMutantsForFile(file, body.value, lines, MAX_MUTANTS, out.length + 1));
  }
  // Evenly spread, so a long first file does not use up the whole sample.
  const step = Math.max(1, out.length / MAX_MUTANTS);
  return Array.from(
    { length: Math.min(out.length, MAX_MUTANTS) },
    (_, i) => out[Math.floor(i * step)],
  ).filter((m) => m !== undefined);
}

/** Where the test stage keeps the lock of this run's acceptance tests (ADR-0015). */
const lockPathOf = (repoRoot: string) =>
  `${repoRoot}/.claude/pipeline-artifacts/acceptance-lock.json`;

/**
 * Runs the locked acceptance tests in the clone, when the run has them: false when they catch the
 * wrong version. A project whose test command leaves them out (shipwright's own `bun run test` runs
 * only the bash suites) would otherwise score as if the change had no tests (#9239).
 */
type LockedCheck = (timeoutMs: number) => Promise<boolean | null>;

async function lockedTestsIn(clone: string, ctx: StageContext): Promise<LockedCheck | null> {
  const { acceptance } = ctx.ports;
  const lockPath = lockPathOf(ctx.repoRoot);
  if (!acceptance.runLocked || !(await ctx.ports.artifacts.read(lockPath)).ok) return null;
  const check: LockedCheck = async (timeoutMs) => {
    const r = await acceptance.runLocked?.(clone, lockPath, timeoutMs);
    return r?.ok ? r.value.passed : null;
  };
  // Only tests that pass on the change as it is can tell a wrong version from a right one.
  return (await check(TIME_BUDGET_MS)) === true ? check : null;
}

async function testsCatch(
  clone: string,
  testCmd: string,
  timeoutMs: number,
  locked: LockedCheck | null,
  ctx: StageContext,
): Promise<boolean | null> {
  if (locked && (await locked(timeoutMs)) === false) return true;
  const res = await ctx.ports.commands.run(testCmd, clone, timeoutMs);
  return res.ok ? !res.value.passed : null;
}

/** True when the tests notice the change, null when it could not be tried. */
async function isCaught(
  clone: string,
  mutant: MutantSpec,
  run: (clone: string) => Promise<boolean | null>,
  ctx: StageContext,
): Promise<boolean | null> {
  const { artifacts } = ctx.ports;
  const path = `${clone}/${mutant.file}`;
  const original = await artifacts.read(path);
  if (!original.ok) return null;
  const wrote = await artifacts.write(path, applyMutantToContent(original.value, mutant));
  if (!wrote.ok) return null;
  const caught = await run(clone);
  const restored = await artifacts.write(path, original.value);
  return restored.ok ? caught : null;
}

async function scoreMutants(
  clone: string,
  mutants: readonly MutantSpec[],
  testCmd: string,
  ctx: StageContext,
): Promise<MutationEvidence> {
  const started = ctx.ports.now();
  const base = await ctx.ports.commands.run(testCmd, clone, TIME_BUDGET_MS);
  if (!base.ok || !base.value.passed) return noScore("the tests do not pass in a fresh copy");
  // A wrong version may hang; three times the normal duration tells a hang from a slow run.
  const timeoutMs = Math.max(30_000, 3 * (ctx.ports.now() - started));
  const locked = await lockedTestsIn(clone, ctx);
  const run = (dir: string) => testsCatch(dir, testCmd, timeoutMs, locked, ctx);
  const total = mutants.length;
  const missed: string[] = [];
  for (const m of mutants) {
    if (ctx.ports.now() - started > TIME_BUDGET_MS)
      return noScore("mutation tests ran out of time");
    const caught = await isCaught(clone, m, run, ctx);
    if (caught === null) return noScore("a mutation test could not run");
    if (!caught) missed.push(`${m.file}:${m.line} (${m.description})`);
    if ((total - missed.length) * 100 < MIN_KILL_PCT * total) break;
  }
  const killed = total - missed.length;
  const scorePct = Math.floor((killed * 100) / total);
  const verdict = scorePct >= MIN_KILL_PCT ? "pass" : "fail";
  return {
    summary: { scorePct, killed, survived: missed.length, total, verdict },
    note: missed.length > 0 ? `tests miss a wrong version of ${missed.join(", ")}` : "",
  };
}

/** Why this change cannot be measured, or null. A symlink could lead a write out of the copy. */
function notMeasurable(files: readonly string[], diff: string, testCmd: string): string | null {
  if (!testCmd.trim()) return "no test command is configured";
  if (/^(?:new|old|new file|deleted file) mode 120000$/m.test(diff)) return "it changes a symlink";
  const other = files.filter((f) => !isDocOrTest(f) && !isMutableSourceFile(f));
  return other.length > 0 ? `mutation tests do not cover ${other.join(", ")}` : null;
}

export async function measureMutationScore(
  headSha: string,
  files: readonly string[],
  diff: string,
  testCmd: string,
  ctx: StageContext,
): Promise<MutationEvidence> {
  const reason = notMeasurable(files, diff, testCmd);
  if (reason) return noScore(reason);
  const clone = await ctx.ports.handoff.prepare(ctx.repoRoot, headSha);
  if (!clone.ok) return noScore("no disposable copy could be made for mutation tests");
  try {
    const mutants = await planMutants(clone.value, diff, ctx);
    if (mutants.length === 0) return noScore("no line of the change can be mutated");
    await ctx.ports.handoff.linkDependencies?.(ctx.repoRoot, clone.value);
    ctx.emit(`  Mutation tests: trying ${mutants.length} wrong version(s) of the change`);
    return await scoreMutants(clone.value, mutants, testCmd, ctx);
  } finally {
    await ctx.ports.handoff.cleanup(clone.value);
  }
}
