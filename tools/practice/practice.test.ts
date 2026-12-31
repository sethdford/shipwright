import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildEnvPorts } from "../../src/adapters/env/build-env-ports";
import { buildFactPorts } from "../../src/adapters/env/repo-facts";
import type { AgentRunner, TaskSpec } from "../../src/shared/kernel/ports";
import { ok } from "../../src/shared/kernel/result";
import { commitAll, gitIn, isolatedRunner } from "../../src/testing/git-fixture";
import { createInMemoryDurability } from "../../src/testing/in-memory-durability";
import { createTestEnv, type TestEnv } from "../../src/testing/test-env";
import { agentPlayer } from "./agent-player";
import { outlineAt, packAt } from "./aids";
import { type Bench, findExercises } from "./exercises";
import { type Exercise, lessonProblem, type Player, practise } from "./practise";
import { askedFor, report } from "./run";
import { chanceOf, compare, reportVersus } from "./versus";

const exercise = (sha: string): Exercise => ({ sha, task: "t", tests: ["t.py"], answer: [] });
const same = (text: string) => text;
const wide = { usd: 100, dearestUsd: 1 };

/** A player whose tries end as told, in order; each call costs a dollar. */
function scripted(
  ends: readonly boolean[],
  lesson = "Register new handlers in the table.",
): Player {
  let turn = 0;
  return {
    attempt: async () => ({ solved: ends[turn++] ?? false, costUsd: 1, output: "" }),
    reflect: async () => ({ lesson, costUsd: 1 }),
  };
}

test("a lesson is kept only when it turned a failure into a pass that does not come without it", async () => {
  const outcome = async (player: Player) =>
    (await practise([exercise("a")], player, same, wide)).results[0]?.outcome;
  expect(await outcome(scripted([true]))).toBe("solved without help");
  expect(await outcome(scripted([false, false]))).toBe("the lesson did not help");
  expect(await outcome(scripted([false, true, true]))).toBe("it was luck");
  expect(await outcome(scripted([false, true, false]))).toBe("lesson kept");
  expect(await outcome(scripted([false, true, false], ""))).toBe("no usable lesson");
});

test("nothing starts that could go over the budget", async () => {
  const all = ["a", "b", "c"].map(exercise);
  const kept = scripted([false, true, false, false, true, false]);
  const session = await practise(all, kept, same, { usd: 9, dearestUsd: 1 });
  expect(session).toMatchObject({ costUsd: 8, left: 1 });
  expect(report(session)).toContain(
    "2 of 2 gave a lesson, for $8.00; the budget had no room for 1 more",
  );
  expect((await practise(all, kept, same, { usd: 3, dearestUsd: 1 })).costUsd).toBe(0);
});

test("a lesson that hands over the change is not tried", () => {
  const answer = ["    return value.strip().casefold()", "}"];
  expect(lessonProblem("Write return value.strip().casefold() there", answer)).toContain("repeats");
  expect(lessonProblem("Names are compared without case }", answer)).toBeNull();
  expect(lessonProblem("x".repeat(301), [])).toContain("too long");
});

test("playing needs a budget that a person typed", () => {
  expect(askedFor(["play", "."])).toContain("--budget");
  expect(askedFor(["play", ".", "--budget", "0"])).toContain("--budget");
  expect(askedFor(["play", "/r", "--budget", "20", "--limit", "2"])).toEqual({
    ...{ verb: "play", roots: ["/r"], limit: 2, budgetUsd: 20, aid: "" },
  });
  expect(askedFor(["find", "/r"])).toMatchObject({ verb: "find", limit: 5 });
  expect(askedFor([])).toContain("find, play or compare");
  expect(askedFor(["compare", "/a,/b", "--with", "pack"])).toContain("--budget");
  expect(askedFor(["compare", "/a,/b", "--budget", "5"])).toContain("--with");
  expect(askedFor(["compare", "/a,/b", "--with", "pack", "--budget", "5"])).toMatchObject({
    roots: ["/a", "/b"],
  });
});

const pairsOf = (repo: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({ repo, exercise: exercise(`${repo}${i}`) }));
const played = (solves: (aided: boolean) => boolean) => async (_: unknown, aided: boolean) => ({
  ...{ solved: solves(aided), costUsd: 1, output: "" },
});

test("the comparison ends by the rules that were written first", async () => {
  // 10 of 12 differences are enough, 9 are not.
  expect(chanceOf(10, 2)).toBeLessThan(0.05);
  expect(chanceOf(9, 3)).toBeGreaterThan(0.05);
  expect(chanceOf(0, 0)).toBe(1);
  const eight = pairsOf("a", 8);
  const helps = await compare(
    eight,
    played((aided) => aided),
    wide,
  );
  expect(helps).toMatchObject({ verdict: "helps", ended: "all played", costUsd: 16 });
  const behind = await compare(
    eight,
    played((aided) => !aided),
    wide,
  );
  expect(behind).toMatchObject({ verdict: "no difference shown", ended: "the aid is behind" });
  expect(behind.pairs).toHaveLength(3);
  const poor = await compare(
    eight,
    played(() => true),
    { usd: 5, dearestUsd: 1 },
  );
  expect(poor).toMatchObject({ ended: "budget", costUsd: 4 });
  expect(reportVersus(helps, "pack")).toContain("With pack: 8.");
});

test("each repository has its turn, and the aided session does not always go first", async () => {
  const order: string[] = [];
  const play = async (pair: { repo: string }, aided: boolean) => {
    order.push(`${pair.repo}${aided ? "+" : ""}`);
    return { solved: true, costUsd: 0, output: "" };
  };
  await compare([...pairsOf("a", 2), ...pairsOf("b", 1)], play, wide);
  expect(order).toEqual(["a+", "a", "b", "b+", "a+", "a"]);
});

let env: TestEnv;
beforeEach(() => {
  env = createTestEnv();
});
afterEach(() => env.cleanup());

/** A project where one change came with a test that needs it, and two others cannot be practised on. */
async function project(): Promise<Bench> {
  const root = join(env.root, "project");
  mkdirSync(root);
  const runner = isolatedRunner(() => env);
  await gitIn(runner, root, "init", "-q", "-b", "main");
  const commit = async (message: string, files: Readonly<Record<string, string>>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    await commitAll(runner, root, message);
  };
  const testOf = (sum: string) => `. ./calc.sh\n[ "$(add 1 2)" = "${sum}" ]\n`;
  await commit("start", { "calc.sh": "add() { echo 0; }\n" });
  await commit("Add two numbers", {
    "calc.sh": "add() { echo $(($1 + $2)); }\n",
    "tests/calc-test.sh": testOf("3"),
  });
  await commit("Only words", { "calc.sh": "# adds\nadd() { echo $(($1 + $2)); }\n" });
  await commit("A test that proves nothing", { "a.sh": "true\n", "tests/a-test.sh": "true\n" });
  const vars = { HOME: env.home, PATH: "/usr/local/bin:/usr/bin:/bin" };
  const shipwright = join(import.meta.dir, "..", "..");
  const ports = buildEnvPorts(vars, shipwright, () => createInMemoryDurability(() => Date.now()));
  return { root, env: ports, template: ["bash", "{file}"] };
}

test("only a change whose tests tell it from its absence is an exercise", async () => {
  const found = await findExercises(await project(), 5);
  expect(found.map((e) => e.task)).toEqual(["Add two numbers"]);
  expect(found[0]?.tests).toEqual(["tests/calc-test.sh"]);
});

test("the agent sees neither the tests nor the history, and the tests judge its work", async () => {
  const bench = await project();
  const [e] = await findExercises(bench, 1);
  if (!e) throw new Error("no exercise");
  const asked: TaskSpec[] = [];
  const seen: string[] = [];
  const usage = { costUsd: 0.5, inputTokens: 1, outputTokens: 1, durationMs: 1 };
  const agent = {
    runTask: async (spec: TaskSpec) => {
      asked.push(spec);
      const log = Bun.spawnSync(["git", "log", "--format=%s"], { cwd: spec.cwd });
      seen.push(log.stdout.toString().trim());
      expect(existsSync(join(spec.cwd, "tests"))).toBe(false);
      const right = "add() { expr $1 + $2; }\n";
      if (spec.data?.includes("Known about")) writeFileSync(join(spec.cwd, "calc.sh"), right);
      return ok({ summary: "Sums are printed.", usage, turns: 1, sessionId: "s" });
    },
  } as unknown as AgentRunner;
  const session = await practise([e], agentPlayer(bench, agent), same, wide);
  expect(session.results).toEqual([
    { sha: e.sha, outcome: "lesson kept", lesson: "Sums are printed." },
  ]);
  expect(session.costUsd).toBe(2);
  expect(asked).toHaveLength(4);
  expect(new Set(seen)).toEqual(new Set(["The project"]));
  expect(asked.some((spec) => existsSync(spec.cwd))).toBe(false);
});

test("the aids are made at the commit where the task starts", async () => {
  const bench = await project();
  const [e] = await findExercises(bench, 1);
  if (!e) throw new Error("no exercise");
  expect(outlineAt(bench.root, `${e.sha}^1`)).toContain("- calc.sh: add (1)");
  const vars = { HOME: env.home, PATH: "/usr/local/bin:/usr/bin:/bin" };
  const durability = createInMemoryDurability(() => Date.now());
  const ports = buildFactPorts(vars, join(import.meta.dir, "..", ".."), () => durability);
  writeFileSync(join(bench.root, "Makefile"), "test:\n\t@true\n");
  await commitAll(
    isolatedRunner(() => env),
    bench.root,
    "make",
  );
  expect(await packAt(ports, bench.root, "HEAD")).toContain("- Test: `make test` (passes");
  expect(await packAt(ports, bench.root, `${e.sha}^1`)).toBe("");
});
