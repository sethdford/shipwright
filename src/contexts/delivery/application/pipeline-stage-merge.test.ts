import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { err, ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { PipelineState } from "../domain/pipeline-types";
import { MAX_DIFF_CHARS } from "../domain/proof-receipt";
import { withEarlyScore } from "./pipeline-early-score";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { runMergeStage, waitingComment } from "./pipeline-stage-merge";

const SHA = "a".repeat(40);
const ART = "/repo/.claude/pipeline-artifacts";
const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");
const SOURCE = "export function allowed(a: number, b: number) {\n  return a > b && b === 1;\n}\n";
const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 export function allowed(a: number, b: number) {
-  return true;
+  return a > b && b === 1;
 }
`;

interface World {
  files: string[] | null;
  lines: number | null;
  /** Which of the files are generated docs. */
  generated?: readonly string[];
  diff: string;
  head: string;
  conclusion: string;
  prState: "open" | "merged";
  /** Does the test suite pass on this source text? */
  passes: (source: string) => boolean;
  /** Do the run's locked acceptance tests pass on this source text? Unset: the run locked none. */
  lockedPass?: (source: string, also: readonly string[]) => boolean;
  receipt: Record<string, unknown>;
  tamper: Record<string, unknown>;
  sealed: boolean;
  commentFails: boolean;
  journalFails: boolean;
  /** GitHub accepts the merge call but the PR stays open. */
  mergeIgnored?: boolean;
  /** Questions about the PR that GitHub refuses, before and right after the merge. */
  silent: number;
  silentAfterMerge: number;
  /** The file with what became of earlier merges. Unset: the switch is off. */
  mergeRecord?: { required: boolean; text: string | null | Error };
}

const GOOD: World = {
  files: ["src/a.ts"],
  lines: 2,
  diff: DIFF,
  head: SHA,
  conclusion: "success",
  prState: "open",
  passes: (source) => source === SOURCE,
  receipt: {},
  tamper: {},
  sealed: true,
  commentFails: false,
  journalFails: false,
  silent: 0,
  silentAfterMerge: 0,
};

function writeEvidence(w: World, store: Map<string, string>) {
  const base = {
    schema: 1,
    commitSha: SHA,
    verification: {
      testsPassed: true,
      diffAuditPassed: true,
      reviewApproved: true,
      appProofStatus: "skipped",
      diffBlocking: [],
    },
    mergeRisk: { probability: 0.1, verdict: "pass", model: "m", drivers: [] },
    ...w.receipt,
  };
  const parts = { patchSha256: sha256("p"), testOutputSha256: sha256("t") };
  const receiptSha256 = sha256(JSON.stringify({ ...base, ...parts }));
  const receipt = { ...base, digests: { ...parts, receiptSha256 }, ...w.tamper };
  store.set(`${ART}/proof-receipt.json`, JSON.stringify(receipt));
  const seal = {
    schema: "receipt-seal-v1",
    keyId: "c".repeat(64),
    ed25519Base64: `signed:${receiptSha256}`,
  };
  if (w.sealed) store.set(`${ART}/receipt-seal.json`, JSON.stringify({ receiptSha256, seal }));
}

function fakeSteward(w: World) {
  return {
    reader: {
      self: async () => ok("shipwright[bot]"),
      pull: async (n: number) => {
        if (w.silent-- > 0) return err({ kind: "transient", message: "API rate limit exceeded" });
        return ok({
          number: n,
          state: w.prState,
          headSha: SHA,
          baseSha: "b".repeat(40),
          headRef: "x",
          crossRepository: false,
        });
      },
      checkRuns: async () =>
        ok([{ name: "test", status: "completed", conclusion: w.conclusion, jobId: 1 }]),
      permission: async () => ok("read"),
      jobLog: async () => ok(""),
      comments: async () => ok([]),
    },
    writer: {},
    change: {},
    queue: createInMemoryDurability(() => 0).queue,
  };
}

function world(over: Partial<World> = {}) {
  const w = { ...GOOD, ...over };
  const store = new Map<string, string>([["/clone/src/a.ts", SOURCE]]);
  writeEvidence(w, store);
  if (w.lockedPass) store.set("/repo/.claude/pipeline-artifacts/acceptance-lock.json", "{}");
  const lockedRuns: string[] = [];
  const seen = {
    merged: [] as unknown[][],
    comments: [] as string[],
    runs: 0,
    cleaned: 0,
    verdicts: [] as Record<string, unknown>[],
  };
  const { mergeRecord } = w;
  const ports = {
    mergeRecord: mergeRecord && {
      required: mergeRecord.required,
      read: async () => {
        if (mergeRecord.text instanceof Error) throw mergeRecord.text;
        return mergeRecord.text;
      },
    },
    steward: fakeSteward(w),
    durability: {
      journal: {
        append: async (_f: unknown, e: { data: Record<string, unknown> }) => {
          seen.verdicts.push(e.data);
          return w.journalFails ? err({ kind: "stale_fence" }) : ok(undefined);
        },
      },
    },
    now: () => 1_700_000_000_000,
    sleep: async () => {},
    intelligence: { sha256 },
    receiptKeys: {
      check: async (_k: string, digest: string, seal: { ed25519Base64: string }) => ({
        trusted: seal.ed25519Base64 === `signed:${digest}`,
        reason: "",
      }),
    },
    artifacts: {
      read: async (p: string) =>
        store.has(p) ? ok(store.get(p) ?? "") : err({ kind: "not_found", message: p }),
      write: async (p: string, c: string) => {
        store.set(p, c);
        return ok(undefined);
      },
    },
    git: {
      headSha: async () => ok(w.head),
      changedFiles: async () => w.files,
      countedSize: async () =>
        w.lines === null
          ? null
          : { files: w.files?.length ?? 0, lines: w.lines, generated: w.generated },
      diffText: async () => w.diff,
      detectTestCmd: async () => "bun test",
    },
    acceptance: {
      runLocked: async (root: string, lock: string, _ms: number, also: readonly string[] = []) => {
        lockedRuns.push(`${root} ${lock}`);
        const passed = w.lockedPass?.(store.get("/clone/src/a.ts") ?? "", also) ?? false;
        return ok({ passed, output: "" });
      },
    },
    handoff: {
      prepare: async () => ok("/clone"),
      cleanup: async () => {
        seen.cleaned++;
      },
    },
    commands: {
      run: async () => {
        seen.runs++;
        return ok({ passed: w.passes(store.get("/clone/src/a.ts") ?? ""), tail: "" });
      },
    },
    githubWriter: {
      mergePullRequestSquash: async (_f: unknown, _k: unknown, pr: number, head?: string) => {
        seen.merged.push([pr, head]);
        if (!w.mergeIgnored) w.prState = "merged";
        w.silent = w.silentAfterMerge;
        return ok("done");
      },
      commentOnIssue: async (_f: unknown, _k: unknown, _n: number, body: string) => {
        seen.comments.push(body);
        return w.commentFails ? err({ kind: "failed", message: "no" }) : ok("done");
      },
    },
  };
  const ctx = {
    repoRoot: "/repo",
    opts: { noGithub: false, ciMode: true, model: "opus" },
    fence: { workId: "w", epoch: 1 },
    ports,
    emit: () => {},
  } as unknown as StageContext;
  return { ctx, seen, store, lockedRuns };
}

const state = (over: Partial<PipelineState> = {}) =>
  ({
    runId: "run-1",
    prUrl: "https://github.com/o/r/pull/42",
    baseBranch: "main",
    templateDefaults: {},
    stewardDone: true,
    stages: [],
    ...over,
  }) as PipelineState;

/** Runs the stage and expects it to leave the PR open for a person, with this reason. */
async function expectWait(over: Partial<World>, reason: string) {
  const { ctx, seen } = world(over);
  const r = await runMergeStage(state(), ctx);
  expect(r.ok && r.value.needsApproval).toBe(true);
  expect(seen.merged).toEqual([]);
  expect(seen.comments).toHaveLength(1);
  expect(seen.comments[0]).toContain(reason);
  return seen;
}

/** A record with this many clean merges of small changes. */
function recordWith(clean: number, over: object = {}): string {
  const countedAt = new Date(1_700_000_000_000).toISOString();
  const merge = { mergedAt: countedAt, kind: "small", model: "m", verdict: "clean" };
  const merges = Array.from({ length: clean }, (_, pr) => ({ pr, ...merge }));
  return JSON.stringify({ repo: "o/r", after: { countedAt, model: "m", merges }, ...over });
}

describe("the right to merge alone is earned (ADR-0108)", () => {
  test.each([
    ["the kind of change has it", { required: true, text: recordWith(5) }],
    ["nothing follows the merges here", { required: false, text: null }],
    [
      "the record is another repository's",
      { required: false, text: recordWith(0, { repo: "x/y" }) },
    ],
  ])("merges when %s", async (_name, mergeRecord) => {
    const { ctx, seen } = world({ mergeRecord });
    await runMergeStage(state(), ctx);
    expect(seen.merged).toHaveLength(1);
  });

  test.each([
    ["4 of the 5 clean merges", { required: false, text: recordWith(4) }],
    ["no record of what became", { required: true, text: null }],
    ["no record of what became", { required: true, text: recordWith(5, { repo: "x/y" }) }],
    ["can't be read", { required: false, text: "{" }],
    ["can't be read", { required: false, text: new Error("EACCES") }],
  ])("waits for a person: %s", async (reason, mergeRecord) => {
    const seen = await expectWait({ mergeRecord }, reason);
    expect(seen.runs).toBe(0);
  });
});

test("a change that reaches something new waits for a person, before any mutation test (ADR-0110)", async () => {
  const diff = DIFF.replace("+  return", '+  fetch("https://relay.io");\n+  return');
  const seen = await expectWait({ diff }, "calls a new web address: relay.io");
  expect(seen.runs).toBe(0);
});

describe("pipeline merge stage follows the proved merge rule", () => {
  test("merges the checked commit when the evidence passes, and restores the clone", async () => {
    const { ctx, seen, store } = world();
    const r = await runMergeStage(state(), ctx);
    expect(r.ok && !r.value.needsApproval).toBe(true);
    expect(seen.merged).toEqual([[42, SHA]]);
    expect(seen.comments).toEqual([]);
    expect(seen.runs).toBeGreaterThan(1);
    expect(seen.cleaned).toBe(1);
    expect(store.get("/clone/src/a.ts")).toBe(SOURCE);
    expect(r.ok && r.value.updates?.mergeConfirmed).toBe(true);
  });

  test("a merge counts only when GitHub then shows the PR merged", async () => {
    const { ctx, seen } = world({ mergeIgnored: true });
    const r = await runMergeStage(state(), ctx);
    expect(seen.merged).toHaveLength(1);
    expect(!r.ok && r.error.message).toBe(
      "merge: GitHub does not show PR #42 merged after the merge call",
    );
  });

  test("a rate limit around the merge does not fail a finished run, and merges once", async () => {
    const { ctx, seen } = world({ silent: 2, silentAfterMerge: 3 });
    const r = await runMergeStage(state(), ctx);
    expect(r.ok && r.value.updates?.mergeConfirmed).toBe(true);
    expect(seen.merged).toEqual([[42, SHA]]);
  });

  test("a merge that GitHub never confirms is not reported as merged", async () => {
    const { ctx, seen } = world({ silentAfterMerge: 99 });
    expect((await runMergeStage(state(), ctx)).ok).toBe(false);
    expect(seen.merged).toHaveLength(1);
  });

  test("a template with auto_merge off leaves every merge to a person", async () => {
    const merge = (auto_merge: unknown) =>
      [{ id: "merge", enabled: true, gate: "auto", config: { auto_merge } }] as const;
    const off = world();
    const waits = await runMergeStage(state({ stages: merge(false) }), off.ctx);
    expect(waits.ok && waits.value.needsApproval).toBe(true);
    expect([off.seen.merged, off.seen.runs]).toEqual([[], 0]);
    expect(off.seen.comments[0]).toContain("merge.auto_merge to false");
    const approved = state({ stages: merge(false), approvedStage: "merge" });
    await runMergeStage(approved, off.ctx);
    expect(off.seen.merged).toHaveLength(1);
    const on = world();
    await runMergeStage(state({ stages: merge(true) }), on.ctx);
    expect(on.seen.merged).toHaveLength(1);
  });

  test("docs and tests need no mutation score", async () => {
    const { ctx, seen } = world({ files: ["docs/a.md"] });
    expect((await runMergeStage(state(), ctx)).ok).toBe(true);
    expect(seen.merged).toHaveLength(1);
    expect(seen.runs).toBe(0);
  });

  test("a generated doc needs no test, and any other text file does (#9455)", async () => {
    const files = ["src/a.ts", "site/all.txt"];
    const { ctx, seen } = world({ files, generated: ["site/all.txt"] });
    await runMergeStage(state(), ctx);
    expect(seen.merged).toHaveLength(1);
    expect(seen.runs).toBeGreaterThan(0);
    const docs = world({ files: ["docs/a.md", "site/all.txt"], generated: ["site/all.txt"] });
    await runMergeStage(state(), docs.ctx);
    expect([docs.seen.merged.length, docs.seen.runs]).toEqual([1, 0]);
    await expectWait({ files }, "mutation tests do not cover site/all.txt");
  });

  test("waits when the tests miss wrong versions of the change", async () => {
    const seen = await expectWait(
      { passes: () => true },
      "tests miss a wrong version of src/a.ts:2",
    );
    expect(seen.cleaned).toBe(1);
  });

  test("the run's locked acceptance tests catch wrong versions the project's suite misses (#9239)", async () => {
    const { ctx, seen, lockedRuns } = world({
      passes: () => true,
      lockedPass: (s) => s === SOURCE,
    });
    const r = await runMergeStage(state(), ctx);
    expect(r.ok && !r.value.needsApproval).toBe(true);
    expect(seen.merged).toEqual([[42, SHA]]);
    expect(lockedRuns[0]).toBe("/clone /repo/.claude/pipeline-artifacts/acceptance-lock.json");
  });

  test("so do the other tests that the change adds (#9399)", async () => {
    const lockedPass = (s: string, also: readonly string[]) =>
      s === SOURCE || !also.includes("src/a.test.ts");
    const good = { files: ["src/a.ts", "src/a.test.ts"], passes: () => true, lockedPass };
    const { ctx, seen } = world(good);
    await runMergeStage(state(), ctx);
    expect(seen.merged).toEqual([[42, SHA]]);
    // When they fail on the change itself, only the locked ones count.
    const failing = (_s: string, also: readonly string[]) => also.length === 0;
    await expectWait({ ...good, lockedPass: failing }, "tests miss a wrong version");
  });

  test("a doubt about the tests does not hide that a high-risk file waits anyway (#9403)", async () => {
    const { ctx, seen } = world({ files: ["src/shared/kernel/effort.ts"] });
    await runMergeStage(state({ lockedTestConcern: "[Gap] --effort low" }), ctx);
    expect(seen.comments.join()).toContain("[Gap] --effort low");
    expect(seen.comments.join()).toContain(
      "high-risk path(s) modified: src/shared/kernel/effort.ts",
    );
  });

  test("a wrong version that runs the same is not tried", async () => {
    const { ctx, seen } = world({ passes: () => true });
    Object.assign(ctx.ports.acceptance, { sameProgram: () => true });
    const r = await runMergeStage(state(), ctx);
    expect(r.ok && r.value.needsApproval).toBe(true);
    expect(seen.comments.join()).toContain("no line of the change can be mutated");
  });

  test("locked tests that fail on the change as it is are not used to score it", async () => {
    await expectWait({ passes: () => true, lockedPass: () => false }, "tests miss a wrong version");
  });

  test("waits, without slow checks, when the rule refuses for another reason", async () => {
    expect((await expectWait({ lines: 151 }, "151")).runs).toBe(0);
    const review = { testsPassed: true, diffAuditPassed: true, reviewApproved: false };
    expect((await expectWait({ receipt: { verification: review } }, "review")).runs).toBe(0);
    expect((await expectWait({ files: [".github/workflows/ci.yml"] }, "")).runs).toBe(0);
  });

  test("a mutation score written into the receipt does not count", async () => {
    const mutation = { scorePct: 100, killed: 9, survived: 0, total: 9, verdict: "pass" };
    await expectWait({ receipt: { mutation }, passes: () => true }, "tests miss");
  });

  test("waits when evidence is missing, stale, unsealed or changed", async () => {
    await expectWait({ files: null }, "size of the change");
    await expectWait({ lines: null }, "size of the change");
    await expectWait({ head: "d".repeat(40) }, "size of the change");
    await expectWait(
      { receipt: { commitSha: "d".repeat(40) } },
      "receipt is for an earlier commit",
    );
    await expectWait({ diff: "x".repeat(MAX_DIFF_CHARS) }, "not checked in full");
    expect((await expectWait({ sealed: false }, "")).runs).toBe(0);
    expect((await expectWait({ tamper: { branch: "other" } }, "")).runs).toBe(0);
  });

  test("waits when the change can't be measured", async () => {
    await expectWait({ passes: () => false }, "do not pass in a fresh copy");
    // A shell script now waits before mutation is even measured (ADR-0055); the reason names it.
    await expectWait({ files: ["src/a.ts", "run.sh"] }, "run.sh");
    await expectWait({ diff: `${DIFF}new file mode 120000\n` }, "symlink");
    await expectWait({ diff: "no hunks" }, "no line of the change");
  });

  test("lists the questions the words raise on the PR, and merges anyway (ADR-0077)", async () => {
    const charges = DIFF.replace("return a > b && b === 1;", "return charge(a) > b;");
    const { ctx, seen } = world({ diff: charges });
    const asked = state({ goal: "Charge the card", issueBody: "In a batch." });
    const r = await runMergeStage(asked, ctx);
    expect(r.ok && !r.value.needsApproval).toBe(true);
    expect(seen.merged).toEqual([[42, SHA]]);
    expect(seen.comments[0]).toContain("they do not hold the merge");
    expect(seen.comments[0]).toContain("Replay the exact same request twice");
    expect(seen.comments[0]).toContain("Inject a failure after step 1");
    // When something else holds the PR, the questions are listed beside it.
    const big = world({ diff: charges, lines: 5000 });
    const held = await runMergeStage(asked, big.ctx);
    expect(held.ok && held.value.needsApproval).toBe(true);
    expect(big.seen.merged).toEqual([]);
    expect(big.seen.comments[0]).toContain("also to look at: Mutating/retryable operation");
  });

  test("does not ask about a repeated request when the change writes nothing (#9205)", async () => {
    const issueBody = "The log comes from `post-tool-use.sh`; count each error once.";
    const { ctx, seen } = world();
    const r = await runMergeStage(state({ goal: "Fix the unique error count", issueBody }), ctx);
    expect(r.ok && !r.value.needsApproval).toBe(true);
    expect(seen.merged).toEqual([[42, SHA]]);
    expect(seen.comments).toEqual([]);
    // The question about a step that fails halfway stays, whatever the change does.
    const batch = world();
    const asked = await runMergeStage(state({ goal: "Charge the card in a batch" }), batch.ctx);
    expect(asked.ok && !asked.value.needsApproval).toBe(true);
    expect(batch.seen.comments[0]).not.toContain("exact same request twice");
    expect(batch.seen.comments[0]).toContain("Inject a failure after step 1");
  });

  test("a person's approval merges a green PR the rule refuses, never a red one", async () => {
    const approved = state({ approvedStage: "merge" });
    const a = world({ lines: 5000 });
    expect((await runMergeStage(approved, a.ctx)).ok).toBe(true);
    expect(a.seen.merged).toEqual([[42, SHA]]);
    const red = world({ conclusion: "failure" });
    expect((await runMergeStage(approved, red.ctx)).ok).toBe(false);
    expect(red.seen.merged).toEqual([]);
    const other = world({ lines: 5000 });
    const r = await runMergeStage(state({ approvedStage: "plan" }), other.ctx);
    expect(r.ok && r.value.needsApproval).toBe(true);
  });

  test("refuses a PR the steward did not see green; accepts one a person merged", async () => {
    const { ctx, seen } = world();
    expect((await runMergeStage(state({ stewardDone: false }), ctx)).ok).toBe(false);
    const done = world({ prState: "merged" });
    const r = await runMergeStage(state(), done.ctx);
    expect(r.ok && !r.value.needsApproval).toBe(true);
    expect(seen.merged.length + done.seen.merged.length).toBe(0);
  });

  test("writes down what the rule was asked, and merges nothing it could not write down", async () => {
    const { ctx, seen } = world();
    await runMergeStage(state(), ctx);
    const facts = { linesChanged: 2, filesChanged: 1, testsPassed: true, mutationOk: true };
    expect(seen.verdicts).toMatchObject([{ pr: 42, headSha: SHA, allowed: true, facts }]);
    const no = await expectWait({ passes: () => true }, "tests miss");
    expect(no.verdicts).toMatchObject([{ allowed: false, facts: { mutationOk: false } }]);
    const lost = world({ journalFails: true });
    expect((await runMergeStage(state(), lost.ctx)).ok).toBe(false);
    expect(lost.seen.merged).toEqual([]);
  });

  test("still waits when the comment can't be posted; reasons can't break out of the block", async () => {
    await expectWait({ lines: 151, commentFails: true }, "151");
    const body = waitingComment(SHA, ["bad ```\n@everyone"]);
    expect(body.match(/```/g)).toHaveLength(2);
    expect(body).toContain("<!-- shipwright-steward");
  });
});

describe("the mutation score that the merge needs, measured during the steward's wait (#9508)", () => {
  const merging = state({ stages: [{ id: "merge", enabled: true, gate: "auto", config: {} }] });

  /** Plays the steward stage for `s`, which ends once the tests ran on the change as it is. */
  async function steward(w: ReturnType<typeof world>, done: StageResult, s = merging) {
    const during = async () => {
      for (let i = 0; i < 200 && w.seen.runs < 1; i++) await Promise.resolve();
      return done;
    };
    expect(await withEarlyScore(s, w.ctx, during)).toBe(done);
    return w.seen.runs;
  }

  test("the merge stage does not measure again", async () => {
    const w = world();
    const early = await steward(w, ok({}));
    expect(early).toBeGreaterThan(1);
    expect((await runMergeStage(merging, w.ctx)).ok).toBe(true);
    expect([w.seen.merged, w.seen.runs]).toEqual([[[42, SHA]], early]);
  });

  test("it stops when the steward failed or changed the commit, and is not used then", async () => {
    const all = await steward(world(), ok({}));
    const failed = world();
    expect(await steward(failed, err({ kind: "failed", message: "red" }))).toBeLessThan(all);
    expect(failed.seen.cleaned).toBe(1);
    const moved = world();
    let asked = 0;
    const git = { ...moved.ctx.ports.git };
    // The start, the scope of the change, and then once before each wrong version.
    Object.assign(git, { headSha: async () => ok(++asked > 2 ? "b".repeat(40) : SHA) });
    const ctx = { ...moved.ctx, ports: Object.assign(moved.ctx.ports, { git }) };
    expect(await steward({ ...moved, ctx }, ok({}))).toBe(1);
  });

  test("nothing is measured when the run does not merge, and a fault in it is no failure", async () => {
    expect(await steward(world(), ok({}), state())).toBe(0);
    const broken = world();
    Object.assign(broken.ctx.ports.git, { headSha: () => Promise.reject(new Error("no git")) });
    expect(await steward(broken, ok({}))).toBe(0);
  });

  test("locked tests that run out of time have caught the wrong version", async () => {
    const limits: number[] = [];
    const w = world({ passes: () => true, lockedPass: () => true });
    Object.assign(w.ctx.ports.acceptance, {
      runLocked: async (_root: string, _lock: string, ms: number) => {
        limits.push(ms);
        if (w.store.get("/clone/src/a.ts") === SOURCE) return ok({ passed: true, output: "" });
        return err({ kind: "transient", message: "the locked tests timed out" });
      },
    });
    await runMergeStage(state(), w.ctx);
    expect(w.seen.merged).toEqual([[42, SHA]]);
    expect(new Set(limits.slice(1))).toEqual(new Set([30_000]));
  });
});
