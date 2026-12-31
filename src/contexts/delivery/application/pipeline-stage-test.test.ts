import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import type { PipelineState } from "../domain/pipeline-types";
import type { StageContext } from "./pipeline-stage-intake";
import { runTest } from "./pipeline-stage-test";

const failing = (...names: string[]) =>
  `calc.test.ts:\n${names.map((n) => `(fail) ${n} [0.10ms]`).join("\n")}\n ${names.length} fail\n`;

interface World {
  readonly head: string;
  /** What the tests print on the base; null when no copy of it can be tested. */
  readonly base: string | null;
  readonly timedOut?: boolean;
  /** Where the command cannot start. */
  readonly missing?: readonly string[];
  readonly minimum?: number;
}

function run(w: World, { ports } = makePipelinePorts({}), runId = "r1") {
  const ran: string[] = [];
  const cleaned: string[] = [];
  const emitted: string[] = [];
  const ctx = {
    repoRoot: "/repo",
    opts: { testCmd: "bun test", acceptanceMode: "off" },
    emit: (l: string) => emitted.push(l),
    ports: {
      ...ports,
      git: { ...ports.git, forkPoint: async () => (w.base === null ? null : "b".repeat(40)) },
      handoff: {
        ...ports.handoff,
        prepare: async () => ok("/base"),
        cleanup: async (dir: string) => void cleaned.push(dir),
      },
      commands: {
        run: async (_cmd: string, cwd: string) => {
          ran.push(cwd);
          const output = cwd === "/base" ? (w.base ?? "") : w.head;
          const timedOut = cwd !== "/base" && w.timedOut === true;
          const missing = w.missing?.includes(cwd) === true;
          const passed = !/\(fail\)/.test(output) && !timedOut && !missing;
          return ok({ passed, timedOut, tail: output, exitCode: missing ? 127 : 0 });
        },
      },
    },
  } as unknown as StageContext;
  const stages = [{ id: "test", enabled: true, gate: "auto", config: { coverage_min: w.minimum } }];
  const state = { runId, stages, baseBranch: "main", issueNumber: "1" } as unknown as PipelineState;
  return runTest(state, ctx).then(async (r) => {
    const kept = await ports.artifacts.read("/repo/.claude/pipeline-artifacts/test-results.json");
    const results = kept.ok ? JSON.parse(kept.value) : null;
    return { r, ran, cleaned, results, emitted: emitted.join("\n") };
  });
}

test("failures that the base has too do not block, and are kept for the pull request", async () => {
  const { r, cleaned, emitted } = await run({
    head: failing("old one", "old two"),
    base: failing("old one", "old two", "fixed since"),
  });
  const oldFailures = ["calc.test.ts > old one", "calc.test.ts > old two"];
  expect(r).toMatchObject({ ok: true, value: { updates: { testsPassed: true, oldFailures } } });
  expect(emitted).toContain("2 failing test(s) already fail on main");
  expect(cleaned).toEqual(["/base"]);
});

test("a run tests the base once, and another run tests it again", async () => {
  const world = { head: failing("old one"), base: failing("old one") };
  const made = makePipelinePorts({});
  expect((await run(world, made)).ran).toEqual(["/repo", "/base"]);
  const second = await run(world, made);
  expect([second.ran, second.r.ok]).toEqual([["/repo"], true]);
  expect((await run(world, made, "r2")).ran).toEqual(["/repo", "/base"]);
});

test("one new failure blocks, and is named", async () => {
  const { r } = await run({ head: failing("old one", "new one"), base: failing("old one") });
  expect(r.ok).toBe(false);
  expect(!r.ok && r.error.message).toContain("Not failing on main: calc.test.ts > new one");
});

test.each<[string, World]>([
  ["the base cannot be tested", { head: failing("a"), base: null }],
  ["the base passes", { head: failing("a"), base: " 3 pass\n 0 fail\n" }],
  ["a failure has no name", { head: `${failing("a")} 1 error\n`, base: failing("a") }],
  ["the tests ran out of time", { head: failing("a"), base: failing("a"), timedOut: true }],
])("blocks when %s", async (_why, w) => {
  expect((await run(w)).r.ok).toBe(false);
});

test("passing tests never run on the base, and coverage below the limit does not block", async () => {
  const { r, ran, emitted } = await run({
    head: "All files | 50 | 60 |\n 3 pass\n 0 fail\n",
    base: "",
    minimum: 80,
  });
  expect(r).toMatchObject({ ok: true, value: { updates: { oldFailures: [] } } });
  expect(ran).toEqual(["/repo"]);
  expect(emitted).toContain("Coverage: 60%, below the template's 80%");
});

test("what the tests counted is kept for the regression check and the dashboard", async () => {
  const summary = " 7 pass\n 0 fail\nAll files | 50 | 72.5 |";
  const { results } = await run({ head: summary, base: null });
  expect(results).toEqual({
    ...{ command: "bun test", coverage: 72.5 },
    summary: { passed: 7, failed: 0 },
  });
  expect((await run({ head: "ok", base: null })).results.summary).toBeNull();
});

test("tests that cannot start are not failing tests, and are repaired only when the base can start them", async () => {
  const missing = { head: "jest: command not found", base: "" };
  const here = await run({ ...missing, missing: ["/repo"] });
  expect(here.r).toMatchObject({ ok: false, error: { nothingToRepair: false } });
  expect(!here.r.ok && here.r.error.message).toMatch(/^\[NO TEST RESULT: a program was not found/);
  const everywhere = await run({ ...missing, missing: ["/repo", "/base"] });
  expect(everywhere.r).toMatchObject({ ok: false, error: { nothingToRepair: true } });
  expect(!everywhere.r.ok && everywhere.r.error.message).toContain("cannot start on main either");
});

test("a run that is cut off is said to have no result, and the base is not asked", async () => {
  const { r, ran } = await run({ head: failing("a"), base: "", timedOut: true });
  expect(!r.ok && r.error.message).toContain("did not finish in time");
  expect(ran).toEqual(["/repo"]);
});
