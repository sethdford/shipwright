/** An agent that does the exercises. Every call costs money; `run.ts play` is the only caller. */
import type { AgentRunner } from "../../src/shared/kernel/ports";
import { type Bench, discard, judge, ready } from "./exercises";
import type { Exercise, Player } from "./practise";

/** The most that one call may cost. */
export const DEAREST_USD = 3;
const MODEL = "opus";
const MINUTES = 30;

const SOLVE = [
  "Solve the task in the data below in this repository.",
  "Read the code it touches first. Change what the task needs and nothing else, in the style that is there.",
  "Run the tests that your change can affect, and go on until they pass.",
  "Your shell has no network. Leave the work in the working tree.",
].join("\n");

const REFLECT = [
  "An agent tried the task in the data below in this repository, and hidden tests failed on its work.",
  "The data holds what the tests printed. Find out what about this repository the agent did not know.",
  "Answer with one sentence of at most 300 characters that would help with other tasks here too.",
  "Do not describe this change, and quote no code of a solution. Answer NONE when there is nothing general.",
].join("\n");

export function agentPlayer(bench: Bench, agent: AgentRunner): Player {
  const ask = (prompt: string, data: string, cwd: string, allowedTools: readonly string[]) =>
    agent.runTask({
      ...{ prompt, data, cwd, allowedTools, model: MODEL, effort: "high" },
      ...{ maxTurns: 200, maxBudgetUsd: DEAREST_USD, timeoutMs: MINUTES * 60_000 },
    });
  const at = async <T>(e: Exercise, use: (dir: string) => Promise<T>): Promise<T> => {
    const dir = await ready(bench, `${e.sha}^1`);
    if (!dir) throw new Error(`the packages of ${e.sha} cannot be installed any more`);
    try {
      return await use(dir);
    } finally {
      discard(dir);
    }
  };
  return {
    attempt: (e, told) =>
      at(e, async (dir) => {
        const known = told ? `\n\n## Known about this repository\n${told}` : "";
        const tools = ["Read", "Grep", "Glob", "Edit", "Write", "Bash"];
        const done = await ask(SOLVE, `## Task\n${e.task}${known}`, dir, tools);
        const usage = done.ok ? done.value.usage : done.error.usage;
        const { passed, output } = await judge(bench, dir, e);
        return { solved: passed, costUsd: usage?.costUsd ?? DEAREST_USD, output };
      }),
    reflect: (e, failed) =>
      at(e, async (dir) => {
        const data = `## Task\n${e.task}\n\n## What the hidden tests printed\n${failed.output.slice(-6000)}`;
        const done = await ask(REFLECT, data, dir, ["Read", "Grep", "Glob"]);
        const said = done.ok ? done.value.summary.trim() : "";
        const usage = done.ok ? done.value.usage : done.error.usage;
        const lesson = /^none\b/i.test(said) ? "" : said;
        return { lesson, costUsd: usage?.costUsd ?? DEAREST_USD };
      }),
  };
}
