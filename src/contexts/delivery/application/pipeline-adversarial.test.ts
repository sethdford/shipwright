import { expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { isAttackPath, parseAttacks, saysValid } from "../domain/adversarial";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

const answer = (...tests: object[]) =>
  `I looked.\n\`\`\`json\n${JSON.stringify({ tests })}\n\`\`\``;
const attack = (name: string) => ({
  path: `tests/${name}.test.ts`,
  claim: `${name} is wrong`,
  content: `test("${name}")`,
});
/** What `bun test` prints about failures. */
const report = (failing: readonly string[]) =>
  [...failing.map((n) => `(fail) ${n} [1.00ms]`), ` ${failing.length} fail`].join("\n");

interface Given {
  readonly config?: Record<string, unknown>;
  /** What the attacker answers, round by round; the last one repeats. */
  readonly attacker: readonly string[];
  readonly judge?: string | null;
  /** Names of tests that fail whenever their file is there, until the build repaired them. */
  readonly bugs?: readonly string[];
  /** The build repairs what it was told about. */
  readonly repairs?: boolean;
  /** What a person does once the run stopped; from then on the build repairs what it was told about. */
  readonly afterStop?: { readonly fixed: boolean; readonly args: readonly string[] };
  readonly oldFailures?: readonly string[];
  readonly existing?: readonly string[];
  readonly diff?: string;
  readonly spent?: number;
  /** What a single test file prints when it fails by itself; without it, only the suite can run. */
  readonly alone?: (path: string, nth: number) => string;
}

/** A whole run with a `compound_quality` stage, and a throwaway copy whose suite sees added files. */
async function run(given: Given) {
  const config = given.config ?? { adversarial: true, max_cycles: 3 };
  const stages = [
    ...TEMPLATE.stages.slice(0, 4).filter((s) => s.id !== "plan"),
    { id: "compound_quality" as const, enabled: true, gate: "auto" as const, config },
  ];
  const { ports, artifacts, recordedCosts } = makePipelinePorts({
    template: { ...TEMPLATE, stages },
  });
  for (const p of given.existing ?? []) artifacts.set(`/tmp/scratch/${p}`, "mine");
  const open = new Set(given.bugs ?? []);
  const goals: string[] = [];
  const asked: string[] = [];
  let suites = 0;
  let stopped = false;
  const single: string[] = [];
  const parsed = parsePipelineArgs(["start", "--goal", "Add JWT", "--test-cmd", "bun test"]);
  if (!parsed.ok) throw new Error(parsed.error);
  const lines: string[] = [];
  const usage = { costUsd: given.spent ?? 0.1, inputTokens: 500, outputTokens: 10, durationMs: 1 };
  const all: typeof ports = {
    ...ports,
    git: { ...ports.git, diffText: async () => given.diff ?? "diff --git a/a.ts b/a.ts\n+ok" },
    commands: {
      run: async (_cmd, cwd) => {
        if (cwd !== "/tmp/scratch") return ok({ passed: true, timedOut: false, tail: "ok" });
        suites += 1;
        const there = [...open].filter((b) => artifacts.has(`${cwd}/tests/${b}.test.ts`));
        const failing = [...(given.oldFailures ?? []), ...there];
        const tail = report(failing);
        return ok({ passed: failing.length === 0, timedOut: false, tail });
      },
      ...(given.alone && {
        runArgv: async (argv: readonly string[]) => {
          single.push(argv.join(" "));
          const tail = given.alone?.(argv.at(-1) ?? "", single.length) ?? "";
          return ok({ passed: tail === "", timedOut: false, tail });
        },
      }),
    },
    agent: {
      ...ports.agent,
      runTask: async (req) => {
        const attacks = req.prompt.includes("adversarial tester");
        if (!attacks && !req.prompt.includes("TEST: VALID")) return ports.agent.runTask(req);
        asked.push(attacks ? "attack" : "confirm");
        const round = asked.filter((a) => a === "attack").length - 1;
        const summary = attacks
          ? given.attacker[Math.min(round, given.attacker.length - 1)]
          : given.judge === undefined
            ? "It is fair.\nTEST: VALID"
            : given.judge;
        if (summary === undefined || summary === null)
          return err({ kind: "timeout", message: "too slow", usage });
        return ok({ summary, usage, turns: 1, sessionId: "a" });
      },
    },
    loopRunner: {
      runBuildLoop: async (req) => {
        goals.push(req.goal);
        if (given.repairs !== false || stopped) {
          for (const b of open) if (req.goal.includes(`${b} is wrong`)) open.delete(b);
        }
        return ok({ output: "LOOP_COMPLETE" });
      },
    },
  };
  const say = (l: string) => void lines.push(l);
  let ended = await runPipelineCommand(parsed.value, all, say);
  let stopLog = "";
  if (given.afterStop) {
    stopLog = lines.splice(0).join("\n");
    stopped = true;
    if (given.afterStop.fixed) open.clear();
    const again = parsePipelineArgs(["resume", ...given.afterStop.args]);
    if (!again.ok) throw new Error(again.error);
    ended = await runPipelineCommand(again.value, all, say);
  }
  const exitCode = ended.ok ? ended.value.exitCode : -1;
  const log = lines.join("\n");
  const kept = [...artifacts.keys()].filter((p) => p.startsWith("/tmp/scratch/"));
  return {
    exitCode,
    goals,
    asked,
    single,
    suites: () => suites,
    log,
    stopLog,
    kept,
    recordedCosts,
  };
}

test("a test that proves a bug sends the change back, and the run goes on once it is fixed", async () => {
  const r = await run({ attacker: [answer(attack("limit")), answer()], bugs: ["limit"] });
  expect(r.exitCode).toBe(0);
  expect(r.goals).toHaveLength(2);
  expect(r.goals[1]).toContain("tests/limit.test.ts");
  expect(r.goals[1]).toContain('test("limit")');
  // The second round starts only after the first test passes.
  expect(r.asked).toEqual(["attack", "confirm", "attack"]);
  expect(r.kept).toEqual([]);
  expect(r.recordedCosts.length).toBeGreaterThanOrEqual(3);
});

test("a change that holds costs one agent call and one run of the suite", async () => {
  const r = await run({ attacker: [answer(attack("limit"), attack("empty"))] });
  expect([r.exitCode, r.goals.length, r.suites()]).toEqual([0, 1, 1]);
  expect(r.asked).toEqual(["attack"]);
  expect(r.log).toContain("The change holds: 2 test(s)");
  const none = await run({ attacker: [answer()] });
  expect([none.suites(), none.log.includes("found nothing to test")]).toEqual([0, true]);
});

test("a failing test that is not fair does not block", async () => {
  const r = await run({
    attacker: [answer(attack("limit"))],
    bugs: ["limit"],
    judge: "Nobody asked for this.\nTEST: INVALID",
  });
  expect([r.exitCode, r.goals.length]).toEqual([0, 1]);
  expect(r.log).toContain("the test may be wrong: limit is wrong");
});

test("only a failure that the added test brings counts", async () => {
  const old = await run({ attacker: [answer(attack("limit"))], oldFailures: ["legacy"] });
  expect([old.exitCode, old.asked]).toEqual([0, ["attack"]]);
  const both = await run({
    attacker: [answer(attack("limit"), attack("empty")), answer()],
    oldFailures: ["legacy"],
    bugs: ["limit"],
  });
  expect(both.goals[1]).toContain("limit is wrong");
  expect(both.goals[1]).not.toContain("empty is wrong");
});

test("a round without a usable answer does not block, and says so", async () => {
  for (const attacker of [["No idea."], []]) {
    const r = await run({ attacker });
    expect([r.exitCode, r.suites()]).toEqual([0, 0]);
    expect(r.log).toContain("does not block");
  }
});

test("max_cycles limits the rounds, and a bug that stays fails the run", async () => {
  const names = ["one", "two", "three", "four"];
  const attacker = names.map((n) => answer(attack(n)));
  const config = { adversarial: true, max_cycles: 2 };
  const limited = await run({ attacker, bugs: names, config });
  expect(limited.exitCode).toBe(0);
  expect(limited.asked.filter((a) => a === "attack")).toHaveLength(2);
  const stays = await run({ attacker, bugs: names, config, repairs: false });
  expect(stays.exitCode).toBe(1);
  expect(stays.asked.filter((a) => a === "attack")).toHaveLength(1);
});

test("no round without the setting, with a symlink in the change, or with little budget left", async () => {
  const attacker = [answer(attack("limit"))];
  const off = await run({ attacker, config: { max_cycles: 3 } });
  const link = await run({ attacker, diff: "diff --git a/l b/l\nnew file mode 120000\n+x" });
  expect([off.asked, link.asked, link.exitCode]).toEqual([[], [], 0]);
  const dear = await run({ attacker: [answer(attack("a")), answer()], bugs: ["a"], spent: 1000 });
  expect(dear.asked).toEqual(["attack", "confirm"]);
});

test("a new test never replaces a file, and its path stays inside the project", async () => {
  const r = await run({
    attacker: [answer(attack("limit"))],
    bugs: ["limit"],
    existing: ["tests/limit.test.ts"],
  });
  expect([r.exitCode, r.suites(), r.goals.length]).toEqual([0, 0, 1]);
  for (const bad of [
    "../x.test.ts",
    "/etc/x.test.ts",
    ".git/hooks/x.test.ts",
    "node_modules/a/x.test.ts",
    "src/app.ts",
    "a b.test.ts",
    "a//x.test.ts",
    "--config=x.test.ts",
  ]) {
    expect([bad, isAttackPath(bad)]).toEqual([bad, false]);
  }
  expect(isAttackPath("src/deep/x.test.ts")).toBe(true);
});

test("an answer is read strictly", () => {
  expect(parseAttacks(answer(attack("a"), attack("a"), { path: "b.test.ts" }))).toHaveLength(1);
  const many = ["a", "b", "c", "d"].map(attack);
  expect(parseAttacks(answer(...many))).toHaveLength(3);
  expect(parseAttacks(answer({ ...attack("a"), content: "x".repeat(20_001) }))).toEqual([]);
  expect(parseAttacks("```json\n{\n```")).toBeNull();
  expect(parseAttacks('```json\n{"tests":1}\n```')).toBeNull();
  expect(saysValid("ok\nTEST: VALID")).toBe(true);
  for (const no of ["TEST: INVALID", "", "TEST: VALID\nor not", "I say TEST: VALID"]) {
    expect([no, saysValid(no)]).toEqual([no, false]);
  }
});

test("a test that nobody could judge does not block, and the log says so", async () => {
  const r = await run({ attacker: [answer(attack("limit"))], bugs: ["limit"], judge: null });
  expect(r.exitCode).toBe(0);
  expect(r.log).toContain("nobody judged the test (too slow): limit is wrong");
});

const failsWith = (path: string) => `${path}:\nerror: expect(received).toBe(expected)\n 1 fail`;

test("a test that can run by itself needs no run of the suite", async () => {
  const holds = await run({ attacker: [answer(attack("limit"))], alone: () => "" });
  expect([holds.exitCode, holds.suites(), holds.asked]).toEqual([0, 0, ["attack"]]);
  expect(holds.single).toEqual(["bun test tests/limit.test.ts"]);
  const bug = await run({
    attacker: [answer(attack("limit")), answer()],
    // Both runs fail; after the repair the test passes.
    alone: (path, nth) => (nth > 2 ? "" : failsWith(path)),
  });
  expect([bug.exitCode, bug.suites(), bug.goals.length]).toEqual([0, 0, 2]);
  expect(bug.kept).toEqual([]);
});

test("a flaky or broken test proves nothing, and one that finds no tests is left to the suite", async () => {
  const flaky = await run({
    attacker: [answer(attack("limit"))],
    alone: (path, nth) => (nth === 1 ? failsWith(path) : ""),
  });
  expect([flaky.asked, flaky.suites()]).toEqual([["attack"], 0]);
  const broken = await run({
    attacker: [answer(attack("limit"))],
    alone: () => "SyntaxError: Unexpected end of file",
  });
  expect([broken.asked, broken.suites()]).toEqual([["attack"], 0]);
  const lost = await run({
    attacker: [answer(attack("limit")), answer()],
    bugs: ["limit"],
    alone: () => "No test files found",
  });
  expect(lost.goals[1]).toContain("limit is wrong");
});

test("what a stop tells a person to do works", async () => {
  const given = { attacker: [answer(attack("limit")), answer()], bugs: ["limit"], repairs: false };
  for (const [fixed, args, builds] of [
    [true, [], 3],
    [false, ["--self-heal", "2"], 4],
  ] as const) {
    const r = await run({ ...given, afterStop: { fixed, args } });
    expect(r.stopLog).toContain("no repair build is left");
    expect(r.stopLog).toContain(["`shipwright pipeline resume", ...args].join(" "));
    expect([r.exitCode, r.goals.length]).toEqual([0, builds]);
    // Only the two repairs before the stop, and the one after it, are told what to fix, and as before.
    for (const goal of r.goals.slice(1)) {
      expect(goal).toContain("Fix the code, and add each test to the project.\n\n### tests/limit");
      expect(goal).not.toContain("person must");
    }
  }
});
