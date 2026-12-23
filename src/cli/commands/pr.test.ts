import { describe, expect, test } from "bun:test";
import type { PrInfo, PrLifecyclePort } from "../../contexts/integrations";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { prCommand } from "./pr";

const SAMPLE_PR: PrInfo = {
  number: 42,
  title: "Shipwright: Fix issue #10",
  body: "Closes #10\n\n<!-- shipwright-idempotency-key: pipeline:r1:pr:feat/fix-10 -->",
  state: "OPEN",
  headRefName: "feat/fix-10",
  baseRefName: "main",
  headRefOid: "abcdef1234567890",
  mergeStateStatus: "CLEAN",
  reviewDecision: "APPROVED",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  statusCheckRollup: [{ state: "SUCCESS" }],
  reviews: [{ state: "APPROVED", submittedAt: "2026-01-02T01:00:00Z" }],
  commits: [{ committedDate: "2026-01-02T00:00:00Z" }],
};

function makePort(overrides: Partial<PrLifecyclePort> = {}): PrLifecyclePort {
  return {
    nowMs: () => Date.parse("2026-01-20T00:00:00Z"),
    readConfig: () => ({ autoMergeEnabled: true, staleDays: 14 }),
    readRiskTierRules: () => ({ high: ["src/**"] }),
    getPrInfo: async () => ok(SAMPLE_PR),
    getPrDiff: async () => ok("diff --git a/x.ts b/x.ts\n+// TODO clean up\n+console.log(1);\n"),
    getPrChangedFiles: async () => ["src/x.ts"],
    getCommitCheckRuns: async () => [{ status: "completed", conclusion: "success" }],
    listOpenAuthoredPrs: async () => ok([SAMPLE_PR]),
    commentOnPr: async () => ok(undefined),
    mergePrSquash: async () => ok(undefined),
    closePr: async () => ok(undefined),
    commentOnIssue: async () => ok(undefined),
    emitEvent: async () => {},
    ...overrides,
  };
}

describe("pr CLI command", () => {
  test("help and unknown subcommands", async () => {
    const io = captureIO();
    expect(
      await prCommand.run(
        ["help"],
        commandContext(io, undefined, {}, undefined, { pr: makePort() }),
      ),
    ).toBe(0);
    expect(io.outLines.join("\n")).toContain("shipwright pr <command>");

    const ioBad = captureIO();
    expect(
      await prCommand.run(
        ["nonexistent"],
        commandContext(ioBad, undefined, {}, undefined, { pr: makePort() }),
      ),
    ).toBe(1);
    expect(ioBad.errLines.join("\n")).toContain("Unknown command");
  });

  test("review analyzes diff, posts comment, and emits event", async () => {
    const comments: string[] = [];
    const events: string[] = [];
    const io = captureIO();
    const code = await prCommand.run(
      ["review", "42"],
      commandContext(io, undefined, {}, undefined, {
        pr: makePort({
          commentOnPr: async (_n, body) => {
            comments.push(body);
            return ok(undefined);
          },
          emitEvent: async (t) => {
            events.push(t);
          },
        }),
      }),
    );
    expect(code).toBe(0);
    expect(comments[0]).toContain("Issues found:** 2");
    expect(events).toContain("pr.review_complete");
  });

  test("merge enforces auto_merge_enabled, SHA discipline, squash merges, and posts issue feedback", async () => {
    const ioOff = captureIO();
    expect(
      await prCommand.run(
        ["merge", "42"],
        commandContext(ioOff, undefined, {}, undefined, {
          pr: makePort({ readConfig: () => ({ autoMergeEnabled: false, staleDays: 14 }) }),
        }),
      ),
    ).toBe(1);

    const feedbackIssues: number[] = [];
    const ioOn = captureIO();
    expect(
      await prCommand.run(
        ["merge", "42"],
        commandContext(ioOn, undefined, {}, undefined, {
          pr: makePort({
            commentOnIssue: async (num) => {
              feedbackIssues.push(num);
              return ok(undefined);
            },
          }),
        }),
      ),
    ).toBe(0);
    expect(feedbackIssues).toEqual([10]);
  });

  test("cleanup closes stale Shipwright PRs and status renders open PR table", async () => {
    const closed: number[] = [];
    const ioCleanup = captureIO();
    expect(
      await prCommand.run(
        ["cleanup"],
        commandContext(ioCleanup, undefined, {}, undefined, {
          pr: makePort({
            closePr: async (n) => {
              closed.push(n);
              return ok(undefined);
            },
          }),
        }),
      ),
    ).toBe(0);
    expect(closed).toEqual([42]);

    const ioStatus = captureIO();
    expect(
      await prCommand.run(
        ["status"],
        commandContext(ioStatus, undefined, {}, undefined, { pr: makePort() }),
      ),
    ).toBe(0);
    expect(ioStatus.outLines.join("\n")).toContain("#42");
  });

  test("cleanup leaves pull requests alone that somebody works on, or that a person opened", async () => {
    const closedWith = async (more: Partial<PrInfo>) => {
      const closed: number[] = [];
      const pr = makePort({
        getPrInfo: async () => ok({ ...SAMPLE_PR, ...more }),
        closePr: async (n) => {
          closed.push(n);
          return ok(undefined);
        },
      });
      const io = captureIO();
      await prCommand.run(["cleanup"], commandContext(io, undefined, {}, undefined, { pr }));
      return closed;
    };
    const yesterday = "2026-01-19T00:00:00Z";
    const ours = "Review\n<!-- shipwright-idempotency-key: pr-comment:42:1 -->";
    expect(await closedWith({ comments: [{ body: ours, createdAt: yesterday }] })).toEqual([42]);
    expect(await closedWith({ comments: [{ body: "Wait", createdAt: yesterday }] })).toEqual([]);
    expect(await closedWith({ commits: [{ committedDate: yesterday }] })).toEqual([]);
    expect(await closedWith({ body: "By hand: an issue in the pipeline" })).toEqual([]);
  });

  test("says that GitHub did not answer instead of that there is no pull request", async () => {
    const down = err({ kind: "failed" as const, message: "HTTP 502" });
    const pr = makePort({ listOpenAuthoredPrs: async () => down, getPrInfo: async () => down });
    for (const args of [["status"], ["cleanup"], ["patrol"], ["review", "42"]]) {
      const io = captureIO();
      expect(await prCommand.run(args, commandContext(io, undefined, {}, undefined, { pr }))).toBe(
        1,
      );
      expect(io.errLines.join("\n")).toContain("HTTP 502");
      expect(io.outLines.join("\n")).not.toContain("No open pull requests");
    }
  });
});
