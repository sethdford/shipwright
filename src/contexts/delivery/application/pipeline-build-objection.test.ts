import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { fakeAcceptance } from "../../../testing/fake-acceptance";
import type { AcceptancePrepared } from "../acceptance-ports";
import type { PipelineState } from "../domain/pipeline-types";
import { buildWithObjection } from "./pipeline-build-objection";
import type { PreparedAcceptance } from "./pipeline-stage-acceptance";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { judgeMerge } from "./pipeline-stage-merge";

const STATE = { goal: "g", issueBody: "", issueNumber: "7", baseBranch: "main" } as PipelineState;
const FIRST: PreparedAcceptance = { brief: "old", tests: ["t.test.ts"], replaced: "", usage: {} };
const objects: StageResult = err({
  kind: "failed",
  message: "LOCKED_TEST_WRONG: AC-3",
  objection: "AC-3",
  usage: { costUsd: 1 },
});

function world(prepared: Partial<AcceptancePrepared>, changed: readonly string[] = ["t.test.ts"]) {
  const acceptance = fakeAcceptance({ prepared });
  const ctx = {
    repoRoot: "/repo",
    opts: { model: "opus" },
    ports: {
      acceptance,
      git: { detectFormatCmd: async () => "", changedFiles: async () => changed },
      costs: { record: async () => undefined },
    },
    emit: () => undefined,
  } as unknown as StageContext;
  const built: PreparedAcceptance[] = [];
  const run = (results: StageResult[], locked = FIRST) =>
    buildWithObjection(STATE, ctx, "bun test", locked, async (tests) => {
      built.push(tests);
      return results[built.length - 1] ?? err({ kind: "failed", message: "built too often" });
    });
  return { acceptance, built, run };
}

describe("a build that objects to a locked acceptance test", () => {
  test("gets one more build on the new tests, and the run remembers that they were replaced", async () => {
    const w = world({
      status: "locked",
      brief: "new",
      tests: ["n.test.ts"],
      replaced: "line 3 is wrong",
      verdict: "line 3 is wrong",
      costUsd: 0.5,
    });
    const res = await w.run([objects, ok({ costUsd: 2 })]);
    expect(w.acceptance.prepares[0]?.objection).toBe("AC-3");
    expect(w.built[1]?.tests).toEqual(["n.test.ts"]);
    expect(res.ok && res.value).toMatchObject({
      costUsd: 3.5,
      updates: { lockedTestsReplaced: "line 3 is wrong" },
    });
  });

  test("gets the reader's reasons when the lock stands, and fails when it objects again", async () => {
    const w = world({ status: "locked", tests: ["t.test.ts"], verdict: "The helper gives it" });
    const res = await w.run([objects, objects]);
    expect(w.built[1]?.brief).toContain("The helper gives it");
    expect(w.built).toHaveLength(2);
    expect(res.ok).toBe(false);
  });

  test("is not heard when the tests were replaced before, or the branch has work", async () => {
    const before = world({ status: "locked" });
    expect((await before.run([objects], { ...FIRST, replaced: "once" })).ok).toBe(false);
    const later = world({ status: "locked" }, ["t.test.ts", "src/a.ts"]);
    expect((await later.run([objects])).ok).toBe(false);
    expect([...before.acceptance.prepares, ...later.acceptance.prepares]).toEqual([]);
  });

  test("fails when no new test could be proven red", async () => {
    const w = world({ status: "failed", detail: "withdrawn" });
    const res = await w.run([objects]);
    expect(res.ok ? "" : res.error.message).toContain("withdrawn");
    expect(w.built).toHaveLength(1);
  });

  test("a later build on replaced tests keeps them known, and the merge waits for a person", async () => {
    const res = await world({}).run([ok({})], { ...FIRST, replaced: "line 3" });
    expect(res.ok && res.value.updates).toEqual({ lockedTestsReplaced: "line 3" });
    const state = { stages: [], lockedTestsReplaced: "line 3" } as unknown as PipelineState;
    const git = { headSha: async () => ({ ok: false }) };
    const ctx = { ports: { git } } as unknown as StageContext;
    expect((await judgeMerge(state, "a".repeat(40), ctx)).reasons).toEqual([
      "the acceptance tests were replaced during the run: line 3",
    ]);
  });
});
