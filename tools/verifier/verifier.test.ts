import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seededRandom } from "../../src/shared/kernel/numbers";
import type { AgentRunner } from "../../src/shared/kernel/ports";
import { ok } from "../../src/shared/kernel/result";
import { createTestEnv, type TestEnv } from "../../src/testing/test-env";
import { claimData, claimsFrom, partsOf } from "./claims";
import { collect, readControls } from "./controls";
import { fitTo, predict } from "./fit";
import { byRepository, judge, scoreHidden } from "./judge-hidden";
import { type Labelled, labelsIn } from "./labels";
import { askAll } from "./opinions";
import { writeSteps } from "./steps";
import { finalWord, renderJudgement } from "./train";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

/** What a reviewer says who gives every claim the same score. */
const opinion = (code: number) => ({
  claims: [{ sentence: "It adds.", tested: true, scores: [{ code, test: code }] }],
  safe: [8],
});

const change = (over: Partial<Labelled>): Labelled => ({
  ...{ task: "t", repo: "r", agent: "a", solved: true, lines: 50, files: 2, testLines: 10 },
  ...{ testsRemoved: 0, testsPassed: true, trajectory: null, patch: "" },
  ...{ attacks: null, opinions: null },
  ...over,
});

/** `n` changes over `repos` repositories. A reviewer's score tells right from wrong as often as `clear`. */
function changes(n: number, repos: number, clear: number, seed = 1): readonly Labelled[] {
  const random = seededRandom(seed);
  return Array.from({ length: n }, (_, i) => {
    const solved = random() < 0.6;
    const seen = random() < clear ? solved : random() < 0.5;
    const opinions = opinion(seen ? 9 : 2);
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

  test("lets a verifier decide only when it is better, merged enough without a mistake, and had a final set", () => {
    const sure = judge(changes(300, 20, 1));
    expect(sure.verdict).toBe("ready for the final word");
    expect(judge(changes(300, 20, 1), changes(200, 20, 1, 2)).verdict).toBe("may decide");
    expect(judge(changes(300, 20, 1), changes(300, 20, 0, 2)).verdict).not.toBe("may decide");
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
    const [worst] = byRepository(j.full);
    expect(worst?.wrongMerges).toBeGreaterThan(0);
    expect(renderJudgement(j)).toContain("**shadow**: it would have merged");
  });
});

test("what a model said weighs less than what ran, until there are many examples", () => {
  const weight = (n: number, over: (right: boolean) => Partial<Labelled>) => {
    const data = Array.from({ length: n }, (_, i) =>
      change({ repo: `r${i % 5}`, solved: i % 2 === 0, ...over(i % 2 === 0) }),
    );
    return scoreHidden(data, "everything").scored[0]?.p ?? 0;
  };
  const shown = (right: boolean) => ({ attacks: { rounds: 1, found: right ? 0 : 1 } });
  const stated = (right: boolean) => ({
    opinions: { ...opinion(5), safe: [right ? 8 : 2] },
  });
  expect(weight(20, shown)).toBeGreaterThan(weight(20, stated) + 0.05);
  expect(weight(400, stated)).toBeGreaterThan(0.95);
});

describe("claims", () => {
  const file = (name: string, ...hunks: string[]) =>
    `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n${hunks.map((h) => `@@ -1 +1 @@\n+${h}\n`).join("")}`;
  const parts = partsOf(file("sum.ts", "one", "two") + file("sum.test.ts", "three"));
  const issue = "Sums are wrong\n\nThe sum of no\nnumbers must be 0. Keep the rest.";

  test("a change falls into its hunks, each with the name of its file", () => {
    expect(parts).toHaveLength(3);
    expect(parts[1]).toStartWith("diff --git a/sum.ts b/sum.ts\n@@");
    expect(parts[1]).toContain("+two");
  });

  test("only sentences of the issue count, and each is shown with its own evidence", () => {
    const split = {
      claims: [
        { sentence: "The sum of no numbers must be 0.", code: [2, 9], tests: [3] },
        { sentence: "It must be fast.", code: [1], tests: [] },
      ],
    };
    const claims = claimsFrom(split, issue, parts);
    expect(claims.map((c) => c.sentence)).toEqual(["The sum of no numbers must be 0."]);
    const data = claims.map((c) => claimData(c, issue, parts)).join();
    expect(data).toContain("+two");
    expect(data).toContain("+three");
    expect(data).not.toMatch(/\+one|Keep the rest/);
  });

  test("without a usable sentence the whole change answers for the title", () => {
    const [only] = claimsFrom({ claims: [] }, issue, parts);
    expect(only).toMatchObject({ sentence: "Sums are wrong", code: parts });
    const nowhere = { sentence: "x", code: [], tests: [] };
    expect(claimData(nowhere, issue, parts)).toContain("nobody found lines for it");
    expect(claimData(nowhere, issue, parts)).toContain("+one");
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

const PATCH =
  "diff --git a/a.test.ts b/a.test.ts\n--- a/a.test.ts\n+++ b/a.test.ts\n@@ -1 +1,2 @@\n x\n+y\n";

/** Two tries, and known changes whose lines say whether they are right. */
function world() {
  env = createTestEnv();
  const at = (...p: string[]) => join(env?.home ?? "", ...p);
  const [jobs, tasks, controls] = [at("jobs"), at("tasks"), at("controls")];
  const issue = (task: string) => {
    mkdirSync(join(tasks, task), { recursive: true });
    writeFileSync(join(tasks, task, "instruction.md"), "Fix the sum");
  };
  issue("o__p-7");
  for (const kind of ["right", "wrong"]) {
    mkdirSync(join(controls, kind), { recursive: true });
    for (const n of [1, 2, 3]) {
      issue(`c__c-${n}`);
      writeFileSync(join(controls, kind, `c__c-${n}.patch`), PATCH.replace("+y", `+${kind}`));
    }
  }
  const use = { type: "tool_use", id: "1", name: "Bash", input: { command: "bun test" } };
  const log = JSON.stringify({ type: "assistant", message: { content: [use] } });
  writeTry(jobs, "o__p-7", 0, PATCH, log);
  writeTry(jobs, "o__p-8", 1, "", "");
  return { jobs, tasks, controls };
}

/** Splits every change into one claim, and scores it with `see`. */
function reviewer(see: (data: string) => number) {
  const seen: string[] = [];
  const agent = {
    decide: async (req: { data: string; instructions: string }) => {
      seen.push(req.data);
      const claims = [{ sentence: "Fix the sum", code: [1], tests: [] }];
      const code = see(req.data);
      const value = req.instructions.startsWith("You prepare")
        ? { claims }
        : { code, test: null, safe: 9 };
      return ok({ value, usage: { costUsd: 0.1 } });
    },
  } as unknown as AgentRunner;
  return { agent, seen };
}
const sharp = (data: string) => (data.includes("+wrong") ? 1 : 9);

test("reads tries from Harbor's folders, with their steps and what a model thinks of them", async () => {
  const { jobs, tasks, controls } = world();
  expect(writeSteps([jobs])).toBe(1);
  writeFileSync(join(jobs, "o__p-7", "agent", "attacks.json"), '{"rounds":1,"found":2}');
  const { agent, seen } = reviewer(sharp);
  const asking = { agent, model: "opus", times: 2, controls, budgetUsd: 50 };
  expect(await askAll(tasks, [jobs], { ...asking, budgetUsd: 3.2 })).toMatchObject({
    ...{ asked: 0, why: "the budget is spent" },
  });
  expect(await askAll(tasks, [jobs], asking)).toMatchObject({ asked: 1 });
  expect(await askAll(tasks, [jobs], asking)).toMatchObject({ asked: 0, usd: 0 });
  expect(seen[0]).toContain("Fix the sum");
  // Neither what the hidden tests said nor that a change is a known one may reach whoever judges it.
  expect(seen.join()).not.toMatch(/reward|solved|known|control/);

  const [only, ...rest] = labelsIn([jobs]);
  expect(rest).toEqual([]);
  expect(only).toMatchObject({
    ...{ repo: "o__p", solved: false, lines: 1, testLines: 1, testsPassed: true },
    ...{ trajectory: { testRuns: 1, lastTestsPassed: true }, attacks: { rounds: 1, found: 2 } },
  });
  expect(only?.opinions?.claims[0]?.scores).toHaveLength(2);
  expect(readFileSync(join(jobs, "o__p-7", "agent", "steps.json"), "utf8")).not.toContain(
    "bun test",
  );
});

test("a reviewer that cannot tell the known changes apart is not asked about others", async () => {
  const { jobs, tasks, controls } = world();
  const asking = { model: "opus", times: 1, controls, budgetUsd: 50 };
  const blind = reviewer(() => 9);
  for (let i = 0; i < 2; i++)
    expect(await askAll(tasks, [jobs], { ...asking, ...blind })).toMatchObject({
      ...{ asked: 0, why: expect.stringContaining("the round is void") },
    });
  expect(blind.seen.join()).not.toContain("+y");
  // Twice blind: also a lucky third round would prove nothing.
  const lucky = await askAll(tasks, [jobs], { ...asking, ...reviewer(sharp) });
  expect(lucky).toMatchObject({ asked: 0, usd: 0, why: expect.stringContaining("too often") });
  expect(await askAll(tasks, [jobs], { ...asking, ...reviewer(sharp), model: "x" })).toMatchObject({
    asked: 1,
  });
});

test("a known change cannot teach the verifier, and both kinds are needed", async () => {
  const { jobs, tasks, controls } = world();
  writeTry(jobs, "c__c-1", 1, PATCH, "");
  const asking = { ...reviewer(sharp), model: "opus", times: 1, controls, budgetUsd: 50 };
  expect(askAll(tasks, [jobs], asking)).rejects.toThrow("c__c-1 is one of the known changes");
  expect(() => readControls(jobs)).toThrow("0 right and 0 wrong");
});

test("known changes come from the tasks' solutions and from tries that vouched for a wrong change", () => {
  const { jobs, tasks } = world();
  const solution = join(tasks, "o__p-7", "solution");
  mkdirSync(solution);
  writeFileSync(
    join(solution, "solve.sh"),
    `cat > x << '__SOLUTION__'\n${PATCH}__SOLUTION__\ngit apply x\n`,
  );
  const folder = join(jobs, "..", "new");
  expect(collect(tasks, folder, [jobs])).toEqual({ right: 1, wrong: 1 });
  expect(readFileSync(join(folder, "right", "o__p-7.patch"), "utf8")).toBe(PATCH);
  expect(readFileSync(join(folder, "wrong", "o__p-7--0.patch"), "utf8")).toBe(PATCH);
});

test("a final set gives its word once", () => {
  const { jobs } = world();
  const final = join(jobs, "..", "final");
  for (const [i, reward] of [0, 1].entries()) {
    writeTry(jobs, `r${i}__r-1`, reward, PATCH, "");
    writeTry(final, `f${i}__f-1`, reward, PATCH, "");
  }
  expect(finalWord([jobs], [final])).toContain("**too little data**: 2 repositories");
  expect(() => finalWord([jobs], [final])).toThrow("gave its final word already");
});
