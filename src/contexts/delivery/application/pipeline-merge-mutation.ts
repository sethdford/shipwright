/**
 * Mutation score of the change under review, for the merge rule (ADR-0047). It makes small wrong
 * versions of the changed lines in a disposable clone and counts how many the tests catch. A run that
 * could not finish gives no score: half a measurement is not evidence.
 */

import { mayBeTestFile } from "../../../shared/kernel/test-path";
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
/** Closing gaps is extra work, so it gets less time; gaps found until then still count. */
const GAP_BUDGET_MS = 600_000;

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
    const mutants = generateMutantsForFile(file, body.value, lines, MAX_MUTANTS, out.length + 1);
    // No test can catch a wrong version that runs the same: `ok: true` in a type (#9399).
    const same = (m: MutantSpec) =>
      ctx.ports.acceptance.sameProgram?.(file, body.value, applyMutantToContent(body.value, m));
    out.push(...mutants.filter((m) => !same(m)));
  }
  // Evenly spread, so a long first file does not use up the whole sample.
  const step = Math.max(1, out.length / MAX_MUTANTS);
  return Array.from(
    { length: Math.min(out.length, MAX_MUTANTS) },
    (_, i) => out[Math.floor(i * step)],
  ).filter((m) => m !== undefined);
}

/** A wrong version may hang; three times the normal duration tells a hang from a slow run. */
const hangLimit = (normalMs: number): number => Math.max(30_000, 3 * normalMs);

/** Where the test stage keeps the lock of this run's acceptance tests (ADR-0015). */
const lockPathOf = (repoRoot: string) =>
  `${repoRoot}/.claude/pipeline-artifacts/acceptance-lock.json`;

/**
 * Runs the locked acceptance tests in the clone, when the run has them: false when they catch the
 * wrong version. A project whose test command leaves them out (shipwright's own `bun run test` runs
 * only the bash suites) would otherwise score as if the change had no tests (#9239). The same goes for
 * the other tests that the change adds, so they run too (#9399).
 */
type LockedCheck = () => Promise<boolean | null>;

async function lockedTestsIn(
  clone: string,
  files: readonly string[],
  ctx: StageContext,
): Promise<LockedCheck | null> {
  const { acceptance } = ctx.ports;
  const lockPath = lockPathOf(ctx.repoRoot);
  if (!acceptance.runLocked || !(await ctx.ports.artifacts.read(lockPath)).ok) return null;
  const checkWith =
    (also: readonly string[]) =>
    async (timeoutMs: number): Promise<boolean | null> => {
      const r = await acceptance.runLocked?.(clone, lockPath, timeoutMs, also);
      // Out of time is an answer here, as it is for the project's own tests.
      if (r && !r.ok && r.error.kind === "transient") return false;
      return r?.ok ? r.value.passed : null;
    };
  // Only tests that pass on the change as it is can tell a wrong version from a right one.
  const own = files.filter(mayBeTestFile);
  for (const also of own.length > 0 ? [own, []] : [[]]) {
    const check = checkWith(also);
    const started = ctx.ports.now();
    if ((await check(TIME_BUDGET_MS)) !== true) continue;
    // Their own time, not that of the whole suite: a wrong version that loops for ever took 2 minutes (#9508).
    const limitMs = hangLimit(ctx.ports.now() - started);
    return () => check(limitMs);
  }
  return null;
}

async function testsCatch(
  clone: string,
  testCmd: string,
  timeoutMs: number,
  locked: LockedCheck | null,
  ctx: StageContext,
): Promise<boolean | null> {
  if (locked && (await locked()) === false) return true;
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

interface Tries {
  /** How many wrong versions were tried before the end, or before the time was up. */
  readonly tried: number;
  readonly missed: readonly MutantSpec[];
  /** Why not every wrong version was tried. */
  readonly stopped?: string;
}

/** A disposable copy of the change, and the files that the change touches. */
interface Copy {
  readonly clone: string;
  readonly files: readonly string[];
}

/** Tries wrong versions one by one in the clone, until `enough` says that the answer is known. */
async function tryMutants(
  { clone, files }: Copy,
  mutants: readonly MutantSpec[],
  testCmd: string,
  budgetMs: number,
  enough: (missed: number) => boolean,
  ctx: StageContext,
): Promise<Tries> {
  const started = ctx.ports.now();
  const missed: MutantSpec[] = [];
  let tried = 0;
  const stop = (stopped: string): Tries => ({ tried, missed, stopped });
  const base = await ctx.ports.commands.run(testCmd, clone, budgetMs);
  if (!base.ok || !base.value.passed) return stop("the tests do not pass in a fresh copy");
  const timeoutMs = hangLimit(ctx.ports.now() - started);
  const locked = await lockedTestsIn(clone, files, ctx);
  const run = (dir: string) => testsCatch(dir, testCmd, timeoutMs, locked, ctx);
  for (const m of mutants) {
    if (ctx.ports.now() - started > budgetMs) return stop("mutation tests ran out of time");
    if (await ctx.stopMeasuring?.()) return stop("the score was no longer needed");
    const caught = await isCaught(clone, m, run, ctx);
    if (caught === null) return stop("a mutation test could not run");
    tried++;
    if (!caught) missed.push(m);
    if (enough(missed.length)) break;
  }
  return { tried, missed };
}

const passesBar = (missed: number, total: number): boolean =>
  (total - missed) * 100 >= MIN_KILL_PCT * total;

async function scoreMutants(
  copy: Copy,
  mutants: readonly MutantSpec[],
  testCmd: string,
  ctx: StageContext,
): Promise<MutationEvidence> {
  const total = mutants.length;
  const tooMany = (missed: number) => !passesBar(missed, total);
  const r = await tryMutants(copy, mutants, testCmd, TIME_BUDGET_MS, tooMany, ctx);
  return r.stopped ? noScore(r.stopped) : evidenceOf(r, total);
}

function evidenceOf(r: Tries, total: number): MutationEvidence {
  const survived = r.missed.length;
  const killed = total - survived;
  const scorePct = Math.floor((killed * 100) / total);
  const verdict = scorePct >= MIN_KILL_PCT ? "pass" : "fail";
  const missed = r.missed.map((m) => `${m.file}:${m.line} (${m.description})`);
  return {
    summary: { scorePct, killed, survived, total, verdict },
    note: survived > 0 ? `tests miss a wrong version of ${missed.join(", ")}` : "",
  };
}

/** Why this change cannot be measured, or null. A symlink could lead a write out of the copy. */
function notMeasurable(files: readonly string[], diff: string, testCmd: string): string | null {
  if (!testCmd.trim()) return "no test command is configured";
  if (/^(?:new|old|new file|deleted file) mode 120000$/m.test(diff)) return "it changes a symlink";
  const other = files.filter((f) => !isDocOrTest(f) && !isMutableSourceFile(f));
  return other.length > 0 ? `mutation tests do not cover ${other.join(", ")}` : null;
}

/** Runs `work` on the wrong versions of the change in a disposable copy, or says why it can't. */
async function withMutants<T>(
  headSha: string,
  files: readonly string[],
  diff: string,
  testCmd: string,
  ctx: StageContext,
  work: (clone: string, mutants: readonly MutantSpec[]) => Promise<T>,
): Promise<T | string> {
  const reason = notMeasurable(files, diff, testCmd);
  if (reason) return reason;
  const clone = await ctx.ports.handoff.prepare(ctx.repoRoot, headSha);
  if (!clone.ok) return "no disposable copy could be made for mutation tests";
  try {
    const mutants = await planMutants(clone.value, diff, ctx);
    if (mutants.length === 0) return "no line of the change can be mutated";
    await ctx.ports.handoff.linkDependencies?.(ctx.repoRoot, clone.value);
    ctx.emit(`  Mutation tests: trying ${mutants.length} wrong version(s) of the change`);
    return await work(clone.value, mutants);
  } finally {
    await ctx.ports.handoff.cleanup(clone.value);
  }
}

/**
 * What this process measured in the `test` stage or during the steward's wait, by what it measured (ADR-0092). It is never written
 * down: the merge rule believes only a score that the pipeline measured itself, and a file could be
 * changed. A run that goes on in another process measures again.
 */
const measured = new WeakMap<object, Map<string, MutationEvidence>>();

function remember(name: string, score: MutationEvidence, ctx: StageContext): void {
  const all = measured.get(ctx.ports) ?? new Map<string, MutationEvidence>();
  measured.set(ctx.ports, all.set(name, score));
}

const nameOf = (headSha: string, files: readonly string[], diff: string, testCmd: string) =>
  JSON.stringify([headSha, files, diff, testCmd]);

export async function measureMutationScore(
  headSha: string,
  files: readonly string[],
  diff: string,
  testCmd: string,
  ctx: StageContext,
): Promise<MutationEvidence> {
  const known = measured.get(ctx.ports)?.get(nameOf(headSha, files, diff, testCmd));
  if (known) {
    ctx.emit("  Mutation tests: this commit was already measured");
    return known;
  }
  const r = await withMutants(headSha, files, diff, testCmd, ctx, (clone, mutants) =>
    scoreMutants({ clone, files }, mutants, testCmd, ctx),
  );
  if (typeof r === "string") return noScore(r);
  if (r.summary) remember(nameOf(headSha, files, diff, testCmd), r, ctx);
  return r;
}

const never = () => false;

/** The wrong versions that the tests miss, when they are too many for the merge rule (ADR-0078). */
export async function findTestGaps(
  headSha: string,
  files: readonly string[],
  diff: string,
  testCmd: string,
  ctx: StageContext,
): Promise<readonly MutantSpec[]> {
  const r = await withMutants(headSha, files, diff, testCmd, ctx, async (clone, mutants) => {
    const tries = await tryMutants({ clone, files }, mutants, testCmd, GAP_BUDGET_MS, never, ctx);
    if (!tries.stopped) {
      const score = evidenceOf(tries, mutants.length);
      remember(nameOf(headSha, files, diff, testCmd), score, ctx);
    }
    return tries;
  });
  if (typeof r === "string" || passesBar(r.missed.length, r.tried)) return [];
  return r.missed;
}

/** How many of `gaps` the tests in the copy catch now; 0 when they do not pass on the change itself. */
export async function countClosedGaps(
  copy: Copy,
  gaps: readonly MutantSpec[],
  testCmd: string,
  ctx: StageContext,
): Promise<number> {
  const r = await tryMutants(copy, gaps, testCmd, GAP_BUDGET_MS, never, ctx);
  return r.tried - r.missed.length;
}
