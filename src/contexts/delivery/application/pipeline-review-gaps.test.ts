import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import type { PatchFile } from "../patch-handoff-port";
import { runReview } from "./pipeline-review";
import type { StageContext } from "./pipeline-stage-intake";

const ART = "/repo/.claude/pipeline-artifacts";
const LOCKED = "tests/a.acceptance.test.ts";
const LOCK = { [`${ART}/acceptance-lock.json`]: JSON.stringify({ tests: [{ path: LOCKED }] }) };
const GAP = "[Gap] f(-1, -2) must be 1 and no test tries it";
const APPROVE = "VERDICT: APPROVE";
const REFUSE = "- [Blocking] the new test proves nothing\nVERDICT: REQUEST_CHANGES";
const ADDED: PatchFile = { path: "tests/a-negative.test.ts", added: 4, deleted: 0 };

interface World {
  /** What the reviewer answers, in turn; the last one repeats. */
  reviews: string[];
  patch: PatchFile[];
  /** Do all tests pass in the fresh copy that has the new ones? */
  greenInCopy: boolean;
  /** Do they pass in the checkout, once the new ones landed? */
  greenInRepo: boolean;
  loopFails: boolean;
  lines: number;
  config: Record<string, unknown>;
  state: Partial<PipelineState>;
}
const NAMED: World = {
  reviews: [`- ${GAP}\n${APPROVE}`, APPROVE],
  patch: [ADDED],
  greenInCopy: true,
  greenInRepo: true,
  loopFails: false,
  lines: 10,
  config: {},
  state: {},
};

async function run(over: Partial<World> = {}, before: Record<string, string> = {}) {
  const w = { ...NAMED, ...over };
  const store = new Map(Object.entries({ ...LOCK, ...before }));
  const open = new Set<string>();
  const lines: string[] = [];
  const goals: { goal: string; maxCostUsd?: number; lockedTests?: readonly string[] }[] = [];
  let landed = 0;
  let reviews = 0;
  const clone = (kind: string) => {
    const dir = `/${kind}${open.size}`;
    open.add(dir);
    return ok(dir);
  };
  const outcome = (passed: boolean) => ok({ passed, timedOut: false, tail: passed ? "" : "red" });
  const ports = {
    now: () => 0,
    agent: {
      runTask: async () => {
        const summary = w.reviews[Math.min(reviews++, w.reviews.length - 1)] ?? "";
        return ok({ summary, usage: { costUsd: 0.1 }, turns: 1, sessionId: "s" });
      },
    },
    artifacts: {
      read: async (p: string) =>
        store.has(p) ? ok(store.get(p) ?? "") : err({ kind: "not_found", message: p }),
      write: async (p: string, c: string) => ok(void store.set(p, c)),
    },
    acceptance: { gate: async () => ok({ status: "passed", detail: "", log: "" }) },
    budget: {
      checkDailyBudget: async () => ok({ exhausted: false, spentUsd: 0, limitUsd: 25 }),
    },
    git: {
      headSha: async () => ok("a".repeat(40)),
      detectTestCmd: async () => "bun test",
      diffStat: async () => "1 file",
      diffText: async () => "+x",
      changedLines: async () => w.lines,
      changedFiles: async (cwd: string) =>
        cwd === "/repo" ? ["src/a.ts"] : w.patch.map((f) => f.path),
      forkPoint: async () => null,
    },
    commands: {
      run: async (_c: string, cwd: string) =>
        outcome(cwd === "/repo" ? w.greenInRepo : w.greenInCopy),
    },
    handoff: {
      prepare: async () => clone("clone"),
      carryOver: async () => clone("copy"),
      cleanup: async (dir: string) => void open.delete(dir),
      exportAndApply: async (
        ...[, , , , refuse]: [
          string,
          string,
          string,
          string,
          (f: readonly PatchFile[]) => string | null,
        ]
      ) => {
        const why = refuse(w.patch);
        if (why) return err({ kind: "failed", message: why });
        landed++;
        return ok({ applied: true, sha: "b".repeat(40) });
      },
    },
    loopRunner: {
      runBuildLoop: async (req: (typeof goals)[number]) => {
        goals.push(req);
        return w.loopFails
          ? err({ kind: "failed", message: "stuck", usage: { costUsd: 0.4 } })
          : ok({ output: "", costUsd: 0.7 });
      },
    },
  };
  const ctx = {
    repoRoot: "/repo",
    opts: { noGithub: true, model: "opus" },
    fence: { workId: "w", epoch: 1 },
    ports,
    emit: (l: string) => void lines.push(l),
  } as unknown as StageContext;
  const stage = (id: string, config = {}) => ({ id, enabled: true, gate: "auto", config });
  const state = {
    ...{ runId: "run-1", goal: "Compare", issueBody: "a reaches b", issueNumber: "7" },
    ...{ baseBranch: "main", costUsd: 1, approvedBudgetUsd: 12, complexity: 3, issueLabels: [] },
    ...{ templateDefaults: {}, stages: [stage("test", w.config), stage("review"), stage("merge")] },
    ...w.state,
  } as unknown as PipelineState;
  const r = await runReview(state, ctx);
  expect([...open]).toEqual([]);
  const updates = r.ok ? r.value.updates : undefined;
  const concern = updates?.lockedTestConcern;
  const costUsd = r.ok ? r.value.costUsd : r.error.usage?.costUsd;
  return { r, updates, concern, costUsd, goals, landed, reviews, store, log: lines.join("\n") };
}

describe("a gap that the review names in the locked tests", () => {
  test("is closed by a test beside them, and the change is tested and reviewed again", async () => {
    const got = await run();
    expect([got.r.ok, got.landed, got.goals.length]).toEqual([true, 1, 1]);
    expect(got.updates).toMatchObject({ reviewApproved: true, testsPassed: true });
    expect(got.concern).toBe("");
    expect(got.goals[0]?.goal).toContain(`- ${GAP}`);
    expect(got.goals[0]).toMatchObject({ maxCostUsd: 2, lockedTests: [LOCKED] });
    // Every review and the round are paid for: 0.1 each, and 0.7.
    expect(got.costUsd).toBeCloseTo(0.1 * got.reviews + 0.7);
    expect(got.reviews % 2).toBe(0);
  });

  test("holds the merge when it is still open, and gets no second round in a run", async () => {
    const still = await run({ reviews: [`${GAP}\n${APPROVE}`] });
    expect([still.landed, still.concern?.includes(GAP)]).toEqual([1, true]);
    const kept = { [`${ART}/review-gaps.json`]: '{"runId":"run-1"}' };
    const later = await run({}, kept);
    expect([later.goals.length, later.concern]).toEqual([0, GAP]);
    expect((await run({}, { [`${ART}/review-gaps.json`]: '{"runId":"old"}' })).landed).toBe(1);
  });

  test("a round without a useful answer changes nothing, and a person decides", async () => {
    const cases: [Partial<World>, string][] = [
      [{ loopFails: true }, "stuck"],
      [{ patch: [] }, "added no test"],
      [{ greenInCopy: false }, "do not pass"],
      [{ patch: [{ path: "src/a.ts", added: 1, deleted: 0 }] }, "not a test"],
      [{ patch: [{ path: LOCKED, added: 1, deleted: 0 }] }, "locked test"],
      [
        { lines: 140, patch: [{ path: "tests/new.test.ts", added: 11, deleted: 0 }] },
        "too many to merge",
      ],
    ];
    for (const [over, why] of cases) {
      const got = await run(over);
      expect([why, got.r.ok, got.landed, got.concern]).toEqual([why, true, 0, GAP]);
      expect(got.log).toContain(why);
      expect(got.costUsd).toBeGreaterThan(0.4);
    }
  });

  test("the test writer hears how much room is left, and is not paid when there is none (#9408)", async () => {
    expect((await run({ lines: 140 })).goals[0]?.goal).toContain("Add at most 10 lines");
    const full = await run({ lines: 145 });
    expect([full.goals.length, full.concern]).toEqual([0, GAP]);
    expect(full.log).toContain("No new tests: with them the change would be too large");
  });

  test("no round when a person merges anyway, or when the review is clean", async () => {
    const wrong = "[Locked] it expects 3 where the issue says 4";
    const cases: [Partial<World>, string][] = [
      [{ reviews: [`${wrong}\n${GAP}\n${APPROVE}`] }, `${wrong} | ${GAP}`],
      [{ reviews: [`No [Gap] findings.\n${APPROVE}`] }, ""],
      [{ lines: 151 }, GAP],
      [{ config: { close_gaps: false } }, GAP],
      [{ state: { oldFailures: ["old"] } }, GAP],
      [{ state: { lockedTestsReplaced: "line 3" } }, GAP],
    ];
    for (const [over, concern] of cases) {
      const got = await run(over);
      expect([over, got.goals.length, got.concern]).toEqual([over, 0, concern]);
    }
  });

  test("new tests that fail, or that the review refuses, send the change back to the build", async () => {
    const red = await run({ greenInRepo: false });
    expect([red.r.ok, red.landed, red.costUsd]).toEqual([false, 1, expect.closeTo(0.8)]);
    const refused = await run({ reviews: [`${GAP}\n${APPROVE}`, REFUSE] });
    expect(refused.r.ok ? "" : refused.r.error.message).toContain("the new test proves nothing");
    expect(refused.costUsd).toBeCloseTo(0.9);
  });
});
