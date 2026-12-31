import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import type { PatchFile } from "../patch-handoff-port";
import { measureMutationScore } from "./pipeline-merge-mutation";
import type { StageContext } from "./pipeline-stage-intake";
import { runTestAndCloseGaps } from "./pipeline-test-gaps";

const ART = "/repo/.claude/pipeline-artifacts";
const SOURCE = "export const f = (a: number, b: number) =>\n  a > b && b === 1;\n";
const DIFF =
  "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -2 +2 @@\n+  a > b && b === 1;\n";
const ADDED: PatchFile = { path: "tests/a.test.ts", added: 4, deleted: 0 };

interface World {
  /** Do the project's tests catch wrong versions before the round? */
  strong: boolean;
  files: string[];
  lines: number;
  patch: PatchFile[];
  /** Do the agent's tests catch wrong versions? */
  useful: boolean;
  /** Do the agent's tests pass on the change as it is? */
  green: boolean;
  loopFails: boolean;
  suitePasses: boolean;
  spent: number;
  config: Record<string, unknown>;
  merges: boolean;
  dayIsSpent: boolean;
}

const WEAK: World = {
  strong: false,
  files: ["src/a.ts"],
  lines: 10,
  patch: [ADDED],
  useful: true,
  green: true,
  loopFails: false,
  suitePasses: true,
  spent: 1,
  config: {},
  merges: true,
  dayIsSpent: false,
};

async function run(over: Partial<World> = {}, before: Record<string, string> = {}) {
  const w = { ...WEAK, ...over };
  const store = new Map(Object.entries(before));
  const lines: string[] = [];
  const goals: { goal: string; maxCostUsd?: number }[] = [];
  const open = new Set<string>();
  let landed = 0;
  let suites = 0;
  let copies = 0;
  let clock = 0;
  let clones = 0;
  const clone = (kind: string) => {
    const dir = `/${kind}${++clones}`;
    open.add(dir);
    store.set(`${dir}/src/a.ts`, SOURCE);
    return ok(dir);
  };
  const ports = {
    now: () => ++clock,
    artifacts: {
      read: async (p: string) =>
        store.has(p) ? ok(store.get(p) ?? "") : err({ kind: "not_found", message: p }),
      write: async (p: string, c: string) => ok(void store.set(p, c)),
    },
    acceptance: { gate: async () => ok({ status: "passed", detail: "", log: "" }) },
    budget: {
      checkDailyBudget: async () => ok({ exhausted: w.dayIsSpent, spentUsd: 0, limitUsd: 25 }),
    },
    git: {
      headSha: async () => ok("a".repeat(40)),
      detectTestCmd: async () => "bun test",
      diffText: async () => DIFF,
      countedSize: async () => ({ files: 1, lines: w.lines }),
      changedFiles: async (cwd: string) => (cwd === "/repo" ? w.files : w.patch.map((f) => f.path)),
      forkPoint: async () => null,
    },
    commands: {
      run: async (_c: string, cwd: string) => {
        if (cwd === "/repo") suites++;
        if (cwd === "/repo") return ok({ passed: w.suitePasses, timedOut: false, tail: "" });
        copies++;
        const same = store.get(`${cwd}/src/a.ts`) === SOURCE;
        const carried = cwd.startsWith("/carried");
        if (same) return ok({ passed: !carried || w.green, timedOut: false, tail: "" });
        return ok({ passed: !(w.strong || (carried && w.useful)), timedOut: false, tail: "" });
      },
    },
    handoff: {
      prepare: async () => clone("clone"),
      carryOver: async () => clone("carried"),
      cleanup: async (dir: string) => void open.delete(dir),
      exportAndApply: async (
        _t: string,
        _b: string,
        _d: string,
        _m: string,
        refuse?: (f: readonly PatchFile[]) => string | null,
      ) => {
        const why = refuse?.(w.patch) ?? null;
        if (why) return err({ kind: "failed", message: why });
        landed++;
        return ok({ applied: true, sha: "b".repeat(40) });
      },
    },
    loopRunner: {
      runBuildLoop: async (req: { goal: string; maxCostUsd?: number }) => {
        goals.push(req);
        if (w.loopFails) return err({ kind: "failed", message: "stuck", usage: { costUsd: 0.4 } });
        return ok({ output: "", costUsd: 0.7 });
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
  const stage = (id: string, enabled: boolean, config = {}) => ({
    id,
    enabled,
    gate: "auto",
    config,
  });
  const state = {
    runId: "run-1",
    goal: "Compare",
    issueBody: "b must be 1",
    issueNumber: "7",
    baseBranch: "main",
    costUsd: w.spent,
    approvedBudgetUsd: 12,
    complexity: 3,
    issueLabels: [],
    templateDefaults: {},
    stages: [stage("test", true, w.config), stage("merge", w.merges)],
  } as unknown as PipelineState;
  const r = await runTestAndCloseGaps(state, ctx);
  expect([...open]).toEqual([]);
  const measure = async (head: string, otherRun = false) => {
    const before = copies;
    const used = otherRun ? { ...ctx, ports: { ...ports } as unknown as typeof ctx.ports } : ctx;
    const { summary } = await measureMutationScore(head, w.files, DIFF, "bun test", used);
    return { killed: summary?.killed, ranTests: copies > before };
  };
  return { r, goals, landed, suites, log: lines.join("\n"), store, measure };
}

describe("closing test gaps", () => {
  test("the merge rule takes this process's own score of the same commit, and no other", async () => {
    const { measure } = await run({ strong: true });
    const head = "a".repeat(40);
    expect(await measure(head)).toEqual({ killed: 1, ranTests: false });
    expect(await measure("b".repeat(40))).toEqual({ killed: 1, ranTests: true });
    expect(await measure(head, true)).toEqual({ killed: 1, ranTests: true });
    const weak = await run({ loopFails: true });
    expect(await weak.measure(head)).toEqual({ killed: 0, ranTests: false });
  });

  test("tests that catch more wrong versions land, and the change is tested again", async () => {
    const { r, goals, landed, suites, log, store } = await run();
    expect([r.ok, landed, suites, goals.length]).toEqual([true, 1, 2, 1]);
    expect(r.ok && r.value.costUsd).toBe(0.7);
    expect(goals[0]?.goal).toContain("src/a.ts:2");
    expect(goals[0]?.goal).toContain("b must be 1");
    expect(goals[0]?.maxCostUsd).toBe(2);
    expect(log).toContain("The new tests catch 1 of 1");
    // One round in a run, also when a later repair comes back here.
    const kept = store.get(`${ART}/test-gaps.json`) ?? "";
    expect((await run({}, { [`${ART}/test-gaps.json`]: kept })).goals).toEqual([]);
    expect((await run({}, { [`${ART}/test-gaps.json`]: '{"runId":"old"}' })).landed).toBe(1);
  });

  test("no round when the tests are strong, or when a person merges anyway", async () => {
    const cases: Partial<World>[] = [
      { strong: true },
      { merges: false },
      { config: { close_gaps: false } },
      { lines: 151 },
      { files: ["src/auth.ts"] },
      { spent: 11.5 },
      { dayIsSpent: true },
    ];
    for (const over of cases) {
      const { r, goals, suites } = await run(over);
      expect([over, r.ok, goals.length, suites]).toEqual([over, true, 0, 1]);
    }
  });

  test("a round without a useful answer changes nothing and fails nothing", async () => {
    const locked = { [`${ART}/acceptance-lock.json`]: '{"tests":[{"path":"tests/a.test.ts"}]}' };
    const cases: [Partial<World>, string, Record<string, string>?][] = [
      [{ loopFails: true }, "stuck"],
      [{ patch: [] }, "added no test"],
      [{ useful: false }, "catch none"],
      [{ green: false }, "catch none"],
      [{ patch: [ADDED, { path: "src/a.ts", added: 1, deleted: 1 }] }, "not a test"],
      [
        { lines: 140, patch: [{ path: "tests/new.test.ts", added: 151, deleted: 0 }] },
        "more than 150",
      ],
      [{}, "locked test", locked],
    ];
    for (const [over, why, before] of cases) {
      const { r, landed, suites, log } = await run(over, before);
      expect([why, r.ok, landed, suites]).toEqual([why, true, 0, 1]);
      expect(log).toContain(why);
      expect(r.ok && (r.value.costUsd ?? 0) > 0).toBe(true);
    }
  });

  test("tests that fail are reported as before", async () => {
    const { r, goals } = await run({ suitePasses: false });
    expect([r.ok, goals.length]).toEqual([false, 0]);
  });
});
