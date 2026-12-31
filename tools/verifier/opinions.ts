/**
 * Asks a model several times how a graded change does on each criterion (`opinions.json`). It never sees
 * the hidden tests or their verdict. IT SPENDS REAL MONEY: at most --budget.
 *
 *   bun tools/verifier/opinions.ts <tasks folder> <job folder…> --budget <usd> [--times 3] [--model opus]
 *
 * Changes that have opinions are left alone, so it can be started again.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { buildCliAgent } from "../../src/adapters/agent/build-cli-agent";
import { BunProcessRunner } from "../../src/adapters/process/bun-process-runner";
import type { AgentRunner } from "../../src/shared/kernel/ports";
import { CRITERIA } from "./criteria";
import { tryFolders } from "./labels";

const MAX_PATCH = 120_000;
const CALL_USD = 1;
const Opinion = z.object(
  Object.fromEntries(CRITERIA.map((c) => [c.id, z.number().min(0).max(10).nullable()])),
);
type Opinion = z.infer<typeof Opinion>;

const ASK = [
  "You judge a change to a repository. The data holds the issue and the change as a diff.",
  "Look for what is wrong before you score. Score each statement by itself from 0 (surely false) to 10 (surely true), or null when the diff cannot tell:",
  ...CRITERIA.map((c) => `- ${c.id}: ${c.asks}`),
].join("\n");

export interface Asking {
  readonly agent: AgentRunner;
  readonly model: string;
  readonly times: number;
  readonly budgetUsd: number;
}

/** Null when the money is spent or the model gave no usable answer; then nothing is kept. */
async function opinionsOn(data: string, spent: { usd: number }, a: Asking) {
  const said: Opinion[] = [];
  while (said.length < a.times) {
    if (spent.usd >= a.budgetUsd) return null;
    const r = await a.agent.decide({
      ...{ instructions: ASK, data, schema: Opinion, model: a.model, effort: "medium" },
      timeoutMs: 300_000,
      maxBudgetUsd: Math.min(CALL_USD, a.budgetUsd - spent.usd),
    });
    spent.usd += r.ok ? r.value.usage.costUsd : r.error.usage.costUsd;
    if (!r.ok) {
      console.error(`no opinion: ${r.error.message}`);
      return null;
    }
    said.push(r.value.value);
  }
  return said;
}

function questionFor(dir: string, tasks: string): string | null {
  const [patch, result] = [join(dir, "agent", "change.patch"), join(dir, "result.json")];
  if (!existsSync(patch) || existsSync(join(dir, "agent", "opinions.json"))) return null;
  const { task_name } = z
    .object({ task_name: z.string() })
    .parse(JSON.parse(readFileSync(result, "utf8")));
  const issue = join(tasks, basename(task_name), "instruction.md");
  const diff = readFileSync(patch, "utf8");
  if (!diff.trim() || !existsSync(issue)) return null;
  return `## Issue\n${readFileSync(issue, "utf8")}\n\n## Change\n${diff.slice(0, MAX_PATCH)}`;
}

export async function askAll(tasks: string, jobs: readonly string[], a: Asking) {
  const spent = { usd: 0 };
  let asked = 0;
  for (const dir of tryFolders(jobs)) {
    const data = questionFor(dir, tasks);
    const said = data === null ? null : await opinionsOn(data, spent, a);
    if (!said) continue;
    writeFileSync(join(dir, "agent", "opinions.json"), `${JSON.stringify(said)}\n`);
    asked++;
  }
  return { asked, usd: spent.usd };
}

if (import.meta.main) {
  const options = {
    budget: { type: "string" },
    times: { type: "string", default: "3" },
    model: { type: "string", default: "opus" },
  } as const;
  const { values, positionals } = parseArgs({ options, allowPositionals: true });
  const [tasks, ...jobs] = positionals;
  const [budgetUsd, times] = [Number(values.budget), Number(values.times)];
  if (!tasks || jobs.length === 0 || !(budgetUsd > 0) || !(times > 0)) {
    console.error(
      "Usage: opinions.ts <tasks> <job folder…> --budget <usd> [--times 3] [--model opus]",
    );
    process.exit(2);
  }
  const agent = buildCliAgent(process.env, new BunProcessRunner());
  const { asked, usd } = await askAll(tasks, jobs, {
    agent,
    model: values.model,
    times,
    budgetUsd,
  });
  console.log(`${asked} changes have new opinions, for $${usd.toFixed(2)}`);
}
