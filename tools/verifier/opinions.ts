/**
 * Asks a model about graded changes, one claim at a time (`opinions.json`). It never sees the hidden tests or
 * their verdict. IT SPENDS REAL MONEY: at most --budget.
 *
 *   bun tools/verifier/opinions.ts <tasks folder> <job folder…> --controls <folder> --budget <usd> [--times 2] [--model opus]
 *
 * Every round starts with changes whose worth is known (controls.ts). When the model cannot tell those apart
 * the round is void and nothing more is asked. Changes that have opinions are left alone, so it can be
 * started again.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { z } from "zod";
import { buildCliAgent } from "../../src/adapters/agent/build-cli-agent";
import { BunProcessRunner } from "../../src/adapters/process/bun-process-runner";
import type { AgentRunner } from "../../src/shared/kernel/ports";
import {
  CLAIM_ASK,
  ClaimScore,
  claimData,
  claimsFrom,
  numbered,
  partsOf,
  SAFE_ASK,
  SafeScore,
  SPLIT_ASK,
  Split,
} from "./claims";
import {
  CONTROL_RULE,
  controlsFor,
  noteRound,
  pairsOrdered,
  readControls,
  voidRounds,
} from "./controls";
import { lowestCode, type Opinions, taskOf, tryFolders } from "./labels";

const CALL_USD = 1;
/** So many changes are asked about after each look at the controls. */
const ROUND = 30;

export interface Asking {
  readonly agent: AgentRunner;
  readonly model: string;
  readonly times: number;
  readonly budgetUsd: number;
  readonly controls: string;
}
interface Spent {
  usd: number;
}
/** The money is spent, or the model gave no usable answer. Nothing half is kept. */
class NoOpinion extends Error {}

async function ask<T>(
  instructions: string,
  data: string,
  schema: z.ZodType<T>,
  spent: Spent,
  a: Asking,
): Promise<T> {
  if (spent.usd >= a.budgetUsd) throw new NoOpinion("the budget is spent");
  const r = await a.agent.decide({
    ...{ instructions, data, schema, model: a.model, effort: "medium", timeoutMs: 300_000 },
    maxBudgetUsd: Math.min(CALL_USD, a.budgetUsd - spent.usd),
  });
  spent.usd += r.ok ? r.value.usage.costUsd : r.error.usage.costUsd;
  if (!r.ok) throw new NoOpinion(r.error.message);
  return r.value.value;
}

async function opinionsOn(
  issue: string,
  patch: string,
  spent: Spent,
  a: Asking,
): Promise<Opinions> {
  const parts = partsOf(patch);
  const whole = `## Issue\n${issue}\n\n## Change\n${numbered(parts)}`;
  const claims = claimsFrom(await ask(SPLIT_ASK, whole, Split, spent, a), issue, parts);
  const scored = claims.map((c) => ({
    ...{ sentence: c.sentence, tested: c.tests.length > 0 },
    scores: [] as z.infer<typeof ClaimScore>[],
  }));
  const safe: (number | null)[] = [];
  for (let i = 0; i < a.times; i++) {
    for (const [k, claim] of claims.entries())
      scored[k]?.scores.push(
        await ask(CLAIM_ASK, claimData(claim, issue, parts), ClaimScore, spent, a),
      );
    safe.push((await ask(SAFE_ASK, whole, SafeScore, spent, a)).safe);
  }
  return { claims: scored, safe };
}

const issueOf = (tasks: string, task: string): string | null => {
  const file = join(tasks, task, "instruction.md");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
};

/** The changes without opinions. */
function open(tasks: string, jobs: readonly string[], known: ReadonlySet<string>) {
  return tryFolders(jobs).flatMap((dir) => {
    const patchFile = join(dir, "agent", "change.patch");
    const file = join(dir, "agent", "opinions.json");
    if (!existsSync(patchFile) || existsSync(file)) return [];
    const [task, patch] = [taskOf(dir), readFileSync(patchFile, "utf8")];
    if (known.has(task))
      throw new Error(`${task} is one of the known changes, so it cannot teach the verifier too`);
    const issue = issueOf(tasks, task);
    return patch.trim() && issue !== null ? [{ issue, patch, file }] : [];
  });
}

/** Whether the model tells the known changes of this round apart. */
async function sees(tasks: string, round: number, spent: Spent, a: Asking): Promise<boolean> {
  const scored: { right: boolean; score: number }[] = [];
  for (const c of controlsFor(round, readControls(a.controls))) {
    const issue = issueOf(tasks, c.task);
    if (issue === null)
      throw new Error(`the tasks folder lacks ${c.task}, which is a known change`);
    const said = await opinionsOn(issue, c.patch, spent, a);
    scored.push({ right: c.right, score: lowestCode(said) });
  }
  const ordered = pairsOrdered(scored);
  const held = noteRound(a.controls, a.model, ordered);
  console.error(`known changes: ${ordered} of ${CONTROL_RULE.ofEachKind ** 2} pairs in order`);
  return held;
}

export async function askAll(tasks: string, jobs: readonly string[], a: Asking) {
  const spent = { usd: 0 };
  let asked = 0;
  const end = (why: string) => ({ asked, usd: spent.usd, why });
  const known = new Set(readControls(a.controls).map((c) => c.task));
  const todo = open(tasks, jobs, known);
  if (voidRounds(a.controls, a.model) >= CONTROL_RULE.maxVoidRounds)
    return end(`${a.model} was blind to the known changes too often`);
  try {
    for (const [i, change] of todo.entries()) {
      if (i % ROUND === 0 && !(await sees(tasks, i / ROUND, spent, a)))
        return end("the round is void: the model cannot tell the known changes apart");
      const said = await opinionsOn(change.issue, change.patch, spent, a);
      writeFileSync(change.file, `${JSON.stringify(said)}\n`);
      asked++;
    }
  } catch (e) {
    if (e instanceof NoOpinion) return end(e.message);
    throw e;
  }
  return end("every change has its opinions");
}

if (import.meta.main) {
  const options = {
    budget: { type: "string" },
    controls: { type: "string" },
    times: { type: "string", default: "2" },
    model: { type: "string", default: "opus" },
  } as const;
  const { values, positionals } = parseArgs({ options, allowPositionals: true });
  const [tasks, ...jobs] = positionals;
  const [budgetUsd, times] = [Number(values.budget), Number(values.times)];
  const { controls, model } = values;
  if (!tasks || jobs.length === 0 || !controls || !(budgetUsd > 0) || !(times > 0)) {
    console.error(
      "Usage: opinions.ts <tasks> <job folder…> --controls <folder> --budget <usd> [--times 2] [--model opus]",
    );
    process.exit(2);
  }
  const agent = buildCliAgent(process.env, new BunProcessRunner());
  const done = await askAll(tasks, jobs, { agent, model, times, budgetUsd, controls });
  console.log(`${done.asked} changes have new opinions, for $${done.usd.toFixed(2)}: ${done.why}`);
}
