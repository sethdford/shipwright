/** Runs the tests of an adversarial round in a throwaway copy of the change (ADR-0053). */
import type { Attack } from "../domain/adversarial";
import { evaluateTestGateDiff } from "../domain/loop-state";
import type { CommandOutcome } from "../ports";
import { aloneTemplate, runAlone } from "./pipeline-attack-alone";
import type { StageContext } from "./pipeline-stage-intake";

// The same 30 min as the `test` stage: it is the same suite.
const TIMEOUT_MS = 1_800_000;

export interface Proven {
  readonly attack: Attack;
  readonly output: string;
}

const textOf = (o: CommandOutcome): string => o.output ?? o.tail;

/** Only a failure that comes with the added test counts, never a suite that fails without it. */
function failsBecauseOfIt(run: CommandOutcome, without: CommandOutcome): boolean {
  if (run.passed || run.timedOut || without.timedOut) return false;
  if (without.passed) return true;
  return evaluateTestGateDiff(false, textOf(run), textOf(without), true).verdict === "new-failures";
}

/** Each test by itself; `rest` are those that only the whole suite can answer for. */
async function proveAlone(
  clone: string,
  attacks: readonly Attack[],
  testCmd: string,
  ctx: StageContext,
): Promise<{ readonly proven: readonly Proven[]; readonly rest: readonly Attack[] }> {
  const template = await aloneTemplate(clone, testCmd, ctx);
  if (!template) return { proven: [], rest: attacks };
  const proven: Proven[] = [];
  const rest: Attack[] = [];
  for (const attack of attacks) {
    const path = `${clone}/${attack.path}`;
    const written = await ctx.ports.artifacts.write(path, `${attack.content.trimEnd()}\n`);
    if (!written.ok) continue;
    const said = await runAlone(attack, clone, template, ctx);
    await ctx.ports.artifacts.remove(path);
    if (said.kind === "fails") proven.push({ attack, output: said.output });
    if (said.kind === "unclear") rest.push(attack);
  }
  return { proven, rest };
}

async function proveBySuite(
  clone: string,
  attacks: readonly Attack[],
  testCmd: string,
  ctx: StageContext,
): Promise<readonly Proven[]> {
  const { artifacts, commands } = ctx.ports;
  const run = async (these: readonly Attack[]): Promise<CommandOutcome | null> => {
    for (const a of these) {
      const written = await artifacts.write(`${clone}/${a.path}`, `${a.content.trimEnd()}\n`);
      if (!written.ok) return null;
    }
    const res = await commands.run(testCmd, clone, TIMEOUT_MS);
    for (const a of these) await artifacts.remove(`${clone}/${a.path}`);
    return res.ok ? res.value : null;
  };
  // Most rounds end here, after one run of the suite.
  const together = await run(attacks);
  if (!together || together.passed) return [];
  const without = await run([]);
  if (!without) return [];
  const proven: Proven[] = [];
  // Each one alone, which also runs a single one a second time: a flaky test proves nothing.
  for (const attack of attacks) {
    const alone = await run([attack]);
    if (alone && failsBecauseOfIt(alone, without)) {
      proven.push({ attack, output: alone.tail });
    }
  }
  return proven;
}

/** The tests that fail on the change. `replace` lets a test that the branch now has run in its first form. */
export async function proveAttacks(
  attacks: readonly Attack[],
  testCmd: string,
  replace: boolean,
  ctx: StageContext,
): Promise<readonly Proven[]> {
  const { artifacts, git, handoff } = ctx.ports;
  const head = await git.headSha(ctx.repoRoot);
  if (!head.ok || attacks.length === 0) return [];
  const clone = await handoff.prepare(ctx.repoRoot, head.value);
  if (!clone.ok) return [];
  try {
    await handoff.linkDependencies?.(ctx.repoRoot, clone.value);
    const taken = await Promise.all(
      attacks.map((a) => artifacts.exists(`${clone.value}/${a.path}`)),
    );
    const usable = replace ? attacks : attacks.filter((_, i) => !taken[i]);
    const { proven, rest } = await proveAlone(clone.value, usable, testCmd, ctx);
    if (rest.length === 0) return proven;
    return [...proven, ...(await proveBySuite(clone.value, rest, testCmd, ctx))];
  } finally {
    await handoff.cleanup(clone.value);
  }
}
