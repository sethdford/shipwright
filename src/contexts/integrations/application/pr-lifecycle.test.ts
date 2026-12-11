import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { PrInfo } from "../domain/pr-lifecycle";
import type { PrLifecyclePorts } from "../pr-ports";
import { runPrCommand } from "./pr-lifecycle";

const samplePr: PrInfo = {
  number: 42,
  title: "Shipwright pipeline fix",
  body: "Closes #10",
  state: "OPEN",
  headRefName: "feat/test",
  baseRefName: "main",
  headRefOid: "abcdef1234567890",
  mergeStateStatus: "CLEAN",
  reviewDecision: "APPROVED",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  statusCheckRollup: [{ state: "SUCCESS" }],
  reviews: [{ state: "APPROVED", submittedAt: "2026-01-02T00:00:00Z" }],
  latestCommitDate: "2026-01-01T12:00:00Z",
};

function makePorts(overrides?: Partial<PrLifecyclePorts>): {
  ports: PrLifecyclePorts;
  calls: string[];
  events: string[];
} {
  const calls: string[] = [];
  const events: string[] = [];
  const ports: PrLifecyclePorts = {
    durability: createInMemoryDurability(() => 1_700_000_000_000),
    reader: {
      getPrInfo: async () => ok(samplePr),
      getPrDiff: async () => ok("diff --git a/a.ts b/a.ts\n+// TODO fix\n+console.log(1)\n"),
      getPrChangedFiles: async () => ok(["a.ts"]),
      listOpenPrs: async () => ok([]),
      getRepoNameWithOwner: async () => ok("test/repo"),
      getCommitCheckRuns: async () => ok([{ status: "completed", conclusion: "success" }]),
    },
    writer: {
      postPrComment: async (_f, _k, pr, body) => {
        calls.push(`comment:${pr}:${body.includes("TODO")}`);
        return ok("done");
      },
      mergePullRequest: async (_f, _k, pr) => {
        calls.push(`merge:${pr}`);
        return ok("done");
      },
      closePullRequest: async (_f, _k, pr) => {
        calls.push(`close:${pr}`);
        return ok("done");
      },
      commentOnIssue: async (_f, _k, issue) => {
        calls.push(`issue-comment:${issue}`);
        return ok("done");
      },
    },
    config: {
      readPrLifecycleConfig: () => ({ autoMergeEnabled: true, staleDays: 14 }),
      readRiskTierRules: () => null,
    },
    appendEventLine: (line) => events.push(line),
    now: () => Date.parse("2026-02-01T00:00:00Z"),
    ...overrides,
  };
  return { ports, calls, events };
}

function makeIo() {
  const out: string[] = [];
  const errLines: string[] = [];
  return {
    out,
    errLines,
    io: { out: (s: string) => out.push(s), err: (s: string) => errLines.push(s) },
  };
}

describe("runPrCommand", () => {
  test("review analyzes diff, posts comment, and emits pr.review_complete", async () => {
    const { ports, calls, events } = makePorts();
    const cap = makeIo();
    expect(await runPrCommand(["review", "42"], ports, cap.io)).toBe(0);
    expect(calls).toContain("comment:42:true");
    expect(events.join("")).toContain("pr.review_complete");
    expect(cap.out.join("\n")).toContain("2 issues found");
  });

  test("merge respects auto_merge_enabled=false and merges when enabled", async () => {
    const disabled = makePorts({
      config: {
        readPrLifecycleConfig: () => ({ autoMergeEnabled: false, staleDays: 14 }),
        readRiskTierRules: () => null,
      },
    });
    const c1 = makeIo();
    expect(await runPrCommand(["merge", "42"], disabled.ports, c1.io)).toBe(1);
    expect(c1.out.join("\n")).toContain("Auto-merge is disabled");

    const enabled = makePorts();
    const c2 = makeIo();
    expect(await runPrCommand(["merge", "42"], enabled.ports, c2.io)).toBe(0);
    expect(enabled.calls).toContain("merge:42");
    expect(enabled.calls).toContain("issue-comment:10");
    expect(enabled.events.join("")).toContain("pr.merged");
  });

  test("cleanup closes stale shipwright PRs", async () => {
    const { ports, calls } = makePorts({
      reader: {
        getPrInfo: async () => ok(samplePr),
        getPrDiff: async () => ok(""),
        getPrChangedFiles: async () => ok([]),
        listOpenPrs: async () =>
          ok([
            {
              number: 99,
              title: "Shipwright pipeline: old PR",
              state: "OPEN",
              createdAt: "2026-01-01T00:00:00Z",
              reviewDecision: "PENDING",
              statusCheckRollup: [],
            },
          ]),
        getRepoNameWithOwner: async () => ok(null),
        getCommitCheckRuns: async () => ok([]),
      },
    });
    const cap = makeIo();
    expect(await runPrCommand(["cleanup"], ports, cap.io)).toBe(0);
    expect(calls).toContain("close:99");
  });

  test("validates missing PR numbers and unknown subcommands", async () => {
    const { ports } = makePorts();
    const c1 = makeIo();
    expect(await runPrCommand(["review"], ports, c1.io)).toBe(1);
    expect(c1.errLines.join("\n")).toContain("PR number required");
    const c2 = makeIo();
    expect(await runPrCommand(["bogus"], ports, c2.io)).toBe(1);
    expect(c2.errLines.join("\n")).toContain("Unknown command");
  });
});
