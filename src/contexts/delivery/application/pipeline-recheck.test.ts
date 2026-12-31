import { describe, expect, test } from "bun:test";
import type { TaskSpec } from "../../../shared/kernel/ports";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import type { PipelineState, StageDefinition } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";
import type { StageContext } from "./pipeline-stage-intake";
import { judgeMerge } from "./pipeline-stage-merge";
import { executePipelineStage } from "./pipeline-stages-delivery";

const OPENED = "a".repeat(40);
const FIXED = "c".repeat(40);
const ART = "/repo/.claude/pipeline-artifacts";
const RECEIPT = `${ART}/proof-receipt.json`;
const DIFF =
  "diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n+x\n";

interface Story {
  /** The lint check is red until the PR's head is the fixed commit. */
  readonly red?: boolean;
  /** Who wrote a review comment that the fix round answers. */
  readonly commentBy?: string;
  /** The commit that the receipt names when the steward starts. */
  readonly receiptFor?: string;
  readonly review?: string;
  readonly testsPass?: boolean;
  readonly lines?: number;
  readonly diff?: string;
  readonly config?: Record<string, unknown>;
  readonly state?: Partial<PipelineState>;
  readonly conflictResolved?: boolean;
  /** The checks themselves move the branch. */
  readonly moves?: boolean;
}

const stage = (id: string, config = {}) =>
  ({ id, enabled: true, gate: "auto", config }) as unknown as StageDefinition;

const comment = (author: string) => ({
  ...{ id: 7, kind: "conversation", author, association: "OWNER", body: "Please rename it" },
  ...{ path: null, line: null, inReplyTo: null, outdated: false, reviewState: null },
  createdAt: "2026-12-26T00:00:00Z",
});

function stewardOf(s: Story, head: () => string) {
  const failing = () => s.red !== false && head() === OPENED;
  const conclusion = () => (failing() ? "failure" : "success");
  const reader = {
    self: async () => ok("shipwright[bot]"),
    pull: async (number: number) =>
      ok({
        ...{ number, state: "open", headSha: head(), baseSha: "b".repeat(40) },
        ...{ headRef: "x", crossRepository: false },
      }),
    checkRuns: async (sha: string) =>
      ok(
        sha === "b".repeat(40)
          ? []
          : [{ name: "lint", status: "completed", conclusion: conclusion(), jobId: 1 }],
      ),
    permission: async () => ok("admin"),
    jobLog: async () => ok("error: unsorted imports"),
    comments: async () => ok(s.commentBy && head() === OPENED ? [comment(s.commentBy)] : []),
  };
  return { reader, writer: {}, change: {} };
}

/** A checkout whose steward round moves the branch from one commit to the next. */
function checkout(s: Story, base: PipelinePorts) {
  let head = OPENED;
  const handoff = {
    ...base.handoff,
    exportAndApply: async () => {
      head = FIXED;
      return ok({ applied: true, sha: FIXED });
    },
  };
  const git = {
    ...base.git,
    headSha: async () => ok(head),
    diffText: async () => s.diff ?? DIFF,
    changedFiles: async () => ["docs/a.md"],
    countedSize: async () => ({ files: 1, lines: s.lines ?? 4 }),
  };
  const commands = {
    run: async () => {
      if (s.moves) head = "d".repeat(40);
      return ok({ passed: s.testsPass ?? true, timedOut: false, tail: "42 pass" });
    },
  };
  return { ports: { git, handoff, commands }, head: () => head };
}

async function play(s: Story = {}) {
  const env = makePipelinePorts(s.review ? { reviewSummary: s.review } : {});
  env.artifacts.set(RECEIPT, JSON.stringify({ commitSha: s.receiptFor ?? OPENED }));
  const asked: TaskSpec[] = [];
  const said: string[] = [];
  const { ports, head } = checkout(s, env.ports);
  const runTask = env.ports.agent.runTask.bind(env.ports.agent);
  const record = (t: TaskSpec) => {
    asked.push(t);
    return runTask(t);
  };
  const all = {
    ...env.ports,
    ...ports,
    agent: { ...env.ports.agent, runTask: record },
    steward: { ...stewardOf(s, head), queue: env.ports.durability.queue },
    baseMerge: { holdsResolvedConflict: async () => s.conflictResolved ?? false },
    loopRunner: {
      runBuildLoop: async () => ok({ output: "  Agent: ok — Sorted the imports.", costUsd: 1 }),
    },
    githubWriter: {
      ...env.ports.githubWriter,
      commentOnIssue: async (_f: unknown, _k: unknown, _n: number, body: string) =>
        ok(void said.push(body)),
    },
    sleep: async () => {},
  } as unknown as PipelinePorts;
  const ctx = {
    ...{ repoRoot: "/repo", ports: all, fence: { workId: "w", epoch: 1 }, emit: () => {} },
    opts: {
      noGithub: false,
      ciMode: true,
      model: "opus",
      testCmd: "bun test",
      acceptanceMode: "off",
    },
  } as unknown as StageContext;
  const state = {
    ...{ runId: "r", goal: "Sort", issueBody: "", issueNumber: "7", issueLabels: [], branch: "x" },
    ...{ prUrl: "https://github.com/o/r/pull/42", baseBranch: "main", templateDefaults: {} },
    ...{ costUsd: 1, approvedBudgetUsd: 12, complexity: 3, appProofStatus: "skipped" },
    ...{ testsPassed: true, reviewApproved: true, stageStatuses: {} },
    stages: [
      ...[stage("test"), stage("review"), stage("compound_quality"), stage("pr")],
      ...[stage("steward", { poll_interval_s: 1, ...s.config }), stage("merge")],
    ],
    ...s.state,
  } as unknown as PipelineState;
  const r = await executePipelineStage("steward", state, ctx);
  if (!r.ok) throw new Error(r.error.message);
  const after = { ...state, ...r.value.updates };
  const receipt = JSON.parse(env.artifacts.get(RECEIPT) ?? "null");
  const { reasons } = await judgeMerge(after, head(), ctx);
  return { after, receipt, asked, said, costUsd: r.value.costUsd, reasons };
}

describe("a PR that the steward changed is checked again (ADR-0087)", () => {
  test("gets a receipt for its new commit when tests, review and audit pass", async () => {
    const r = await play();
    expect(r.receipt.commitSha).toBe(FIXED);
    expect(r.receipt.verification).toMatchObject({ testsPassed: true, reviewApproved: true });
    expect(r.after).toMatchObject({ stewardDone: true, notRechecked: "", reviewApproved: true });
    expect(r.reasons.join()).not.toContain("earlier commit");
    expect(r.said.join()).toContain(`The new receipt is for commit ${FIXED}`);
    // The fix round and the new review.
    expect(r.costUsd).toBeCloseTo(1.1);
  });

  test("its reviewer sees what the fix round recorded", async () => {
    const data = (await play()).asked[0]?.data ?? "";
    expect(data).toContain('the builder CLAIMS, unchecked: "Sorted the imports."');
  });

  test("a PR that the steward left alone is not checked again", async () => {
    const r = await play({ red: false });
    expect([r.asked.length, r.receipt.commitSha, r.costUsd]).toEqual([0, OPENED, 0]);
  });

  test("waits, with the reason, when a check finds something", async () => {
    const cases: [Story, string][] = [
      [{ review: "- [Blocking] wrong order\nVERDICT: REQUEST_CHANGES" }, "wrong order"],
      [{ testsPass: false }, "test failed on it"],
      [{ diff: `${DIFF}+AKIA${"ABCDEFGHIJKLMNOP"}\n` }, "compound_quality failed on it"],
      [{ moves: true }, "commit changed while it was checked"],
    ];
    for (const [story, why] of cases) {
      const r = await play(story);
      expect(r.after.notRechecked).toContain(why);
      expect(r.reasons[0]).toContain(why);
      expect(r.said).toEqual([]);
    }
  });

  test("is not checked, and waits, when that is not allowed or not safe", async () => {
    const noReview = [stage("test"), stage("steward", { poll_interval_s: 1 }), stage("merge")];
    const cases: [Story, string][] = [
      [{ config: { recheck: false } }, "steward.recheck"],
      [{ state: { approvedBudgetUsd: 1.5 } }, "no budget left"],
      [{ state: { stages: noReview } }, "no test and review stage"],
      [{ commentBy: "seth" }, "a review comment of seth"],
      [{ receiptFor: "e".repeat(40) }, "interrupted steward pass"],
    ];
    for (const [story, why] of cases) {
      const r = await play(story);
      expect([why, r.asked.length, r.receipt.commitSha === FIXED]).toEqual([why, 0, false]);
      expect(r.reasons[0]).toContain(why);
    }
  });

  test("goes on from a pass that stopped, and still knows who asked for a change", async () => {
    const earlier = { receiptFor: "e".repeat(40), red: false };
    const left = { stewardStoppedAt: OPENED };
    const clear = await play({ ...earlier, state: left });
    expect(clear.receipt.commitSha).toBe(OPENED);
    const cases: [Partial<PipelineState>, string][] = [
      [{ ...left, notRechecked: "it answers a review comment of seth" }, "comment of seth"],
      [{ stewardStoppedAt: "f".repeat(40) }, "interrupted steward pass"],
      [{ ...left, passedOnRerun: "lint" }, "passed on the same code: lint"],
    ];
    for (const [state, why] of cases) {
      const r = await play({ ...earlier, state });
      expect([r.asked.length, r.reasons[0]]).toEqual([0, expect.stringContaining(why)]);
    }
  });

  test("a change that its receipt blocks keeps no receipt, so a killed run cannot merge it", async () => {
    const stages = [stage("test"), stage("review"), stage("steward"), stage("merge")];
    const r = await play({ diff: `${DIFF}+AKIA${"ABCDEFGHIJKLMNOP"}\n`, state: { stages } });
    expect(r.receipt).toBeNull();
    expect(r.reasons[0]).toContain("Diff audit blocked");
  });

  test("a review bot's comment is no reason to wait", async () => {
    expect((await play({ commentBy: "claude[bot]" })).receipt.commitSha).toBe(FIXED);
  });

  test("costs nothing when a person merges anyway", async () => {
    const off = [
      stage("test"),
      stage("review"),
      stage("steward"),
      stage("merge", { auto_merge: false }),
    ];
    for (const s of [{ lines: 151 }, { conflictResolved: true }, { state: { stages: off } }]) {
      const r = await play(s);
      expect([r.asked.length, r.receipt.commitSha]).toEqual([0, OPENED]);
      expect(r.reasons.length).toBeGreaterThan(0);
    }
  });
});
