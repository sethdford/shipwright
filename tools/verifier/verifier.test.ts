import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seededRandom } from "../../src/shared/kernel/numbers";
import type { AgentRunner } from "../../src/shared/kernel/ports";
import { ok } from "../../src/shared/kernel/result";
import { createTestEnv, type TestEnv } from "../../src/testing/test-env";
import { fitTo, predict } from "./fit";
import { judge, scoreHidden } from "./judge-hidden";
import { type Labelled, labelsIn } from "./labels";
import { askAll } from "./opinions";
import { writeSteps } from "./steps";
import { renderJudgement } from "./train";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

const change = (over: Partial<Labelled>): Labelled => ({
  ...{ task: "t", repo: "r", agent: "a", solved: true, lines: 50, files: 2, testLines: 10 },
  ...{ testsRemoved: 0, testsPassed: true, trajectory: null, opinions: [] },
  ...over,
});

/** `n` changes over `repos` repositories. A reviewer's score tells right from wrong as often as `clear`. */
function changes(n: number, repos: number, clear: number, seed = 1): readonly Labelled[] {
  const random = seededRandom(seed);
  return Array.from({ length: n }, (_, i) => {
    const solved = random() < 0.6;
    const seen = random() < clear ? solved : random() < 0.5;
    const asked = seen ? 9 : 2;
    const opinions = [{ asked, edges: asked, safe: 8, proven: 5 }];
    return change({
      repo: `r${i % repos}`,
      solved,
      lines: 10 + Math.floor(random() * 200),
      opinions,
    });
  });
}

describe("fit", () => {
  test("finds the feature that decides, and stays between 0 and 1 when it always does", () => {
    const data = Array.from({ length: 40 }, (_, i) => ({ x: [i % 2, 7], y: (i % 2) as 0 | 1 }));
    const m = fitTo(data);
    expect(predict(m, [1, 7])).toBeGreaterThan(0.85);
    expect(predict(m, [0, 7])).toBeLessThan(0.15);
    expect(predict(m, [1000, 7])).toBeLessThanOrEqual(1);
  });

  test("gives the base rate when nothing tells the changes apart", () => {
    const data = Array.from({ length: 40 }, (_, i) => ({ x: [3], y: (i < 30 ? 1 : 0) as 0 | 1 }));
    expect(predict(fitTo(data), [3])).toBeCloseTo(0.75, 2);
  });
});

describe("judge", () => {
  test("never scores a repository with a model that saw it", () => {
    // In each repository the size says something else, so what was learned there would give it away.
    const odd = [0, 1, 2, 3].flatMap((r) =>
      [10, 5000].map((lines, i) => change({ repo: `r${r}`, lines, solved: (r + i) % 2 === 0 })),
    );
    expect(scoreHidden(odd, "size and tests").auc).toBeLessThanOrEqual(0.5);
  });

  test("lets a verifier decide only when it is better and merged enough without a mistake", () => {
    const sure = judge(changes(300, 20, 1));
    expect(sure.verdict).toBe("may decide");
    expect(sure.full.wouldMerge).toBeGreaterThanOrEqual(60);
    expect(judge(changes(60, 20, 1))).toMatchObject({ verdict: "shadow" });
  });

  test("says stop when the opinions are noise, and asks for more repositories first", () => {
    expect(judge(changes(300, 20, 0)).verdict).toBe("stop");
    expect(judge(changes(300, 5, 1)).verdict).toBe("too little data");
    expect(() => judge([change({})])).toThrow("two repositories");
  });

  test("a verifier that is often right but would merge a wrong change stays in the shadow", () => {
    const mostly = changes(300, 20, 1).map((c, i) => (i % 30 === 0 ? { ...c, solved: false } : c));
    const j = judge(mostly);
    expect(j.full.wrongMerges).toBeGreaterThan(0);
    expect(j.verdict).toBe("shadow");
    expect(renderJudgement(j, 300)).toContain("**shadow**: it would have merged");
  });
});

/** A try as Harbor leaves it. */
function writeTry(jobs: string, name: string, reward: number, patch: string, log: string) {
  const dir = join(jobs, name);
  const kept = join(dir, "agent", "transcripts");
  mkdirSync(kept, { recursive: true });
  const result = {
    ...{ task_name: `x/${name}`, agent_info: { name: "shipwright-thin" } },
    agent_result: { cost_usd: 1, metadata: { ended: "finished", handed_in: true } },
    verifier_result: { rewards: { reward } },
  };
  writeFileSync(join(dir, "result.json"), JSON.stringify(result));
  writeFileSync(join(dir, "agent", "change.patch"), patch);
  writeFileSync(join(kept, "1.jsonl"), log);
}

test("reads tries from Harbor's folders, with their steps and what a model thinks of them", async () => {
  env = createTestEnv();
  const [jobs, tasks] = [join(env.home, "jobs"), join(env.home, "tasks")];
  mkdirSync(join(tasks, "o__p-7"), { recursive: true });
  writeFileSync(join(tasks, "o__p-7", "instruction.md"), "Fix the sum");
  const patch =
    "diff --git a/a.test.ts b/a.test.ts\n--- a/a.test.ts\n+++ b/a.test.ts\n@@ -1 +1,2 @@\n x\n+y\n";
  const use = { type: "tool_use", id: "1", name: "Bash", input: { command: "bun test" } };
  writeTry(
    jobs,
    "o__p-7",
    0,
    patch,
    JSON.stringify({ type: "assistant", message: { content: [use] } }),
  );
  writeTry(jobs, "o__p-8", 1, "", "");
  expect(writeSteps([jobs])).toBe(1);

  const seen: string[] = [];
  const agent = {
    decide: async (req: { data: string }) => {
      seen.push(req.data);
      return ok({ value: { asked: 3, edges: 2, safe: 9, proven: 1 }, usage: { costUsd: 0.4 } });
    },
  } as unknown as AgentRunner;
  const asking = { agent, model: "opus", times: 3 };
  expect(await askAll(tasks, [jobs], { ...asking, budgetUsd: 0.5 })).toMatchObject({ asked: 0 });
  expect(seen).toHaveLength(2);
  expect(await askAll(tasks, [jobs], { ...asking, budgetUsd: 5 })).toMatchObject({ asked: 1 });
  expect(await askAll(tasks, [jobs], { ...asking, budgetUsd: 5 })).toEqual({ asked: 0, usd: 0 });
  expect(seen[0]).toContain("Fix the sum");
  // What the hidden tests said must not reach whoever judges the change.
  expect(seen.join()).not.toMatch(/reward|solved/);

  const [only, ...rest] = labelsIn([jobs]);
  expect(rest).toEqual([]);
  expect(only).toMatchObject({
    ...{ repo: "o__p", solved: false, lines: 1, testLines: 1, testsPassed: true },
    trajectory: { testRuns: 1, lastTestsPassed: true },
  });
  expect(only?.opinions).toHaveLength(3);
  expect(readFileSync(join(jobs, "o__p-7", "agent", "steps.json"), "utf8")).not.toContain(
    "bun test",
  );
});
