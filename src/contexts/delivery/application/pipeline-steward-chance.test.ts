import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { PipelineState } from "../domain/pipeline-types";
import type { CheckRun } from "../domain/steward-ci";
import type { StageContext } from "./pipeline-stage-intake";
import { judgeMerge } from "./pipeline-stage-merge";
import { runStewardStage } from "./pipeline-stage-steward";

const SHA = "a".repeat(40);
const passed: CheckRun = { name: "test", status: "completed", conclusion: "success", jobId: 1 };
const failed: CheckRun = { ...passed, conclusion: "failure" };

const REVIEW = {
  ...{ id: 7, kind: "review", author: "claude[bot]", association: "NONE", isBot: true },
  ...{ path: null, line: null, inReplyTo: null, outdated: false, reviewState: "COMMENTED" },
};

interface Story {
  /** What the check shows at each poll; the last one repeats. */
  readonly checks: readonly CheckRun[];
  /** Polls that find the job log not there yet. */
  readonly logLate?: number;
  /** Whether the fixer changes code in each round. */
  readonly changes?: readonly boolean[];
  /** What git says when it refuses the push; the push succeeds when absent. */
  readonly pushError?: string;
  /** What a review bot wrote in the body of its review. */
  readonly review?: string;
}

/** A PR whose check behaves as told, and a fixer that costs $1 a round. */
async function play({ checks, logLate = 0, changes = [], pushError, review }: Story) {
  const seen = { polls: 0, logs: 0, goals: [] as string[], reruns: [] as number[] };
  const out: string[] = [];
  let clock = 1_700_000_000_000;
  const pull = { state: "open", headSha: SHA, baseSha: "b".repeat(40), headRef: "x" };
  const reader = {
    self: async () => ok("shipwright[bot]"),
    pull: async (number: number) => ok({ number, ...pull, crossRepository: false }),
    checkRuns: async (sha: string) =>
      ok(sha === SHA ? [checks[Math.min(seen.polls++, checks.length - 1)]] : []),
    permission: async () => ok("read"),
    jobLog: async () =>
      seen.logs++ < logLate
        ? err({ kind: "failed", message: "gh: Not Found (HTTP 404)" })
        : ok("(fail) a slow test\nerror: timed out"),
    comments: async () =>
      ok(review ? [{ ...REVIEW, body: review, createdAt: "2026-12-31T00:00:00Z" }] : []),
  };
  const writer = {
    rerunJob: async (_f: unknown, _k: unknown, id: number) => ok(seen.reruns.push(id)),
  };
  const ports = {
    steward: { reader, writer, change: {}, queue: createInMemoryDurability(() => 0).queue },
    artifacts: {
      read: async (p: string) => err({ kind: "not_found", message: p }),
      write: async () => ok(undefined),
    },
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    git: { headSha: async () => ok(SHA), currentBranch: async () => ok("x") },
    githubWriter: {
      pushBranch: async () =>
        pushError ? err({ kind: "failed" as const, message: pushError }) : ok(true),
    },
    handoff: {
      prepare: async () => ok("/clone"),
      exportAndApply: async () =>
        ok({ applied: changes[seen.goals.length - 1] ?? false, sha: "c".repeat(40) }),
      carryOver: async () => ok("/tmp/carried"),
      cleanup: async () => {},
    },
    loopRunner: {
      runBuildLoop: async ({ goal }: { goal: string }) => {
        seen.goals.push(goal);
        return ok({ output: "", costUsd: 1 });
      },
    },
  };
  const opts = { noGithub: false, ciMode: true, model: "opus", testCmd: "bun test" };
  const fence = { workId: "w", epoch: 1 };
  const emit = (l: string) => out.push(l);
  const ctx = { repoRoot: "/repo", opts, fence, ports, emit } as unknown as StageContext;
  const prUrl = "https://github.com/o/r/pull/42";
  const state = {
    runId: "r",
    stages: [],
    prUrl,
    branch: "x",
    issueLabels: [],
    costUsd: 0,
  } as unknown as PipelineState;
  return { result: await runStewardStage(state, ctx), ...seen, out: out.join("\n"), state, ctx };
}

describe("a check that failed by chance (#357)", () => {
  test("runs again when the agent finds nothing to change, and the merge then waits for a person", async () => {
    const r = await play({ checks: [failed, passed] });
    expect(r.reruns).toEqual([1]);
    expect(r.result.ok && r.result.value.costUsd).toBe(1);
    const updates = r.result.ok ? r.result.value.updates : {};
    expect(updates).toMatchObject({ stewardDone: true, passedOnRerun: "test" });
    const verdict = await judgeMerge({ ...r.state, ...updates }, SHA, r.ctx);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons).toEqual(["these checks failed and then passed on the same code: test"]);
  });

  test("runs again only once: a check that stays red stops the stage", async () => {
    const r = await play({ checks: [failed] });
    expect(r.reruns).toEqual([1]);
    expect(!r.result.ok && r.result.error.message).toBe("steward: no change");
    expect(!r.result.ok && r.result.error.usage?.costUsd).toBe(2);
  });

  test("a later fix clears the doubt, because every check then runs on new code", async () => {
    const r = await play({ checks: [failed, failed, passed], changes: [false, true] });
    expect(r.result.ok && r.result.value.updates).toEqual({ stewardDone: true, passedOnRerun: "" });
  });
});

describe("a review comment that needs no change (#9456)", () => {
  const review = "Consider a shorter name.";

  test("does not fail the run: the green PR waits for a person, who sees why", async () => {
    const r = await play({ checks: [passed], review });
    expect(r.goals).toHaveLength(1);
    expect(r.result.ok && r.result.value.costUsd).toBe(1);
    const updates = r.result.ok ? r.result.value.updates : {};
    const verdict = await judgeMerge({ ...r.state, ...updates }, SHA, r.ctx);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons.join()).toContain(
      "nothing to change for a review comment of claude[bot]",
    );
  });

  test("is settled when an earlier round changed the code for it", async () => {
    const r = await play({ checks: [passed], review, changes: [true, false] });
    expect(r.goals).toHaveLength(2);
    expect(r.result.ok && r.result.value.updates).toEqual({ stewardDone: true, passedOnRerun: "" });
  });

  test("hides no failed check", async () => {
    const r = await play({ checks: [failed], review });
    expect(!r.result.ok && r.result.error.message).toBe("steward: no change");
  });
});

describe("the log of a failed check that is not there yet (#357)", () => {
  test("is waited for, and the reason is shown, before an agent is asked to fix anything", async () => {
    const r = await play({ checks: [failed, failed, failed, passed], logLate: 2, changes: [true] });
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0]).toContain("error: timed out");
    expect(r.out).toContain("cannot read the log of a failed check (test: gh: Not Found");
  });

  test("does not hold the stage for ever", async () => {
    const r = await play({
      checks: [...Array(6).fill(failed), passed],
      logLate: 99,
      changes: [true],
    });
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0]).toContain("could not be read");
    expect(r.result.ok).toBe(true);
  });
});

describe("a steward push that origin rejects", () => {
  test("stops with one line that says what a person must do", async () => {
    const pushError = " ! [rejected]          HEAD -> x (non-fast-forward)\nerror: failed to push";
    const r = await play({ checks: [failed, failed], changes: [true], pushError });
    const message = r.result.ok ? "" : r.result.error.message;
    expect(message).not.toContain("\n");
    expect(message).toContain("git push origin --delete x");
  });
});
