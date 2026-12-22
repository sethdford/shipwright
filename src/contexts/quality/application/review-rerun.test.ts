import { describe, expect, test } from "bun:test";
import type { ReviewCheckRun, ReviewRerunPort } from "../review-rerun-ports";
import { runReviewRerun } from "./review-rerun";

const SHA = "abcdef1234567890";
const check = (status: string, conclusion: string | null, name = "claude-review") => ({
  name,
  status,
  conclusion,
});

function world(overrides: Partial<ReviewRerunPort> = {}, looks: ReviewCheckRun[][] = []) {
  const lines: string[] = [];
  const comments: string[] = [];
  const events: string[] = [];
  let now = 0;
  let look = 0;
  const port: ReviewRerunPort = {
    readPolicyRerunMarker: async () => "<!-- again -->",
    readPolicyTimeoutMinutes: async (fallback) => fallback,
    listPrCommentBodies: async () => comments,
    getPrHeadSha: async () => SHA,
    postPrComment: async (_pr, _sha, body) => comments.push(body) > 0,
    getRepoNameWithOwner: async () => "o/r",
    listReviewCheckRuns: async () => looks[Math.min(look++, looks.length - 1)] ?? [],
    recordRerunEvent: async (pr, sha, agent) => void events.push(`${pr} ${sha} ${agent}`),
    nowEpochSec: () => now,
    sleepMs: async (ms) => {
      now += ms / 1000;
    },
    ...overrides,
  };
  const io = { out: (l: string) => void lines.push(l), err: (l: string) => void lines.push(l) };
  const run = (...args: string[]) => runReviewRerun(args, port, io);
  return { run, comments, events, said: () => lines.splice(0).join("\n") };
}

describe("review-rerun request", () => {
  test("asks once for each version of the pull request", async () => {
    const w = world();
    expect(await w.run("request", "7", SHA)).toBe(0);
    expect(await w.run("request", "7", SHA)).toBe(0);
    expect(w.said()).toContain("already requested");
    expect(w.comments).toHaveLength(1);
    expect(w.events).toEqual(["7 abcdef1 shipwright"]);
    expect(await w.run("request", "7", "9999999")).toBe(0);
    expect(w.comments).toHaveLength(2);
  });

  test("a request for one version and a mention of another do not count together", async () => {
    const w = world();
    w.comments.push("<!-- again --> sha:0000000", `I looked at sha:${SHA}`);
    await w.run("check", "7");
    expect(w.said()).toContain("No rerun requested");
  });

  test("a comment that could not be posted is a failure", async () => {
    const w = world({ postPrComment: async () => false });
    expect(await w.run("request", "7", SHA)).toBe(1);
    expect(w.events).toEqual([]);
    expect(await w.run("request", "7")).toBe(1);
  });
});

test("review-rerun check tells the current version", async () => {
  const w = world();
  await w.run("request", "7", SHA);
  w.said();
  expect(await w.run("check", "7")).toBe(0);
  expect(w.said()).toBe(`▸ Rerun already requested for current head abcdef1\nhead_sha=${SHA}`);
  expect(await w.run("check")).toBe(1);
  expect(await world({ getPrHeadSha: async () => null }).run("check", "7")).toBe(1);
});

describe("review-rerun wait", () => {
  test("waits until every review check has ended", async () => {
    const other = check("completed", "failure", "lint");
    const done = check("completed", "success");
    const w = world({}, [[other], [other, check("in_progress", null)], [other, done]]);
    expect(await w.run("wait", "7", SHA)).toBe(0);
    expect(w.said()).toContain("Review check passed");
  });

  test("a review that failed, was cancelled or ran out of time has not passed", async () => {
    for (const end of ["failure", "action_required", "cancelled", "timed_out", "stale"]) {
      const w = world({}, [[check("completed", "success"), check("completed", end)]]);
      expect(await w.run("wait", "7", SHA)).toBe(1);
      expect(w.said()).toContain("Review check failed");
    }
  });

  test("gives up after the time that was given", async () => {
    const w = world({}, [[]]);
    expect(await w.run("wait", "7", SHA, "2")).toBe(1);
    expect(w.said()).toContain("timed out after 2m");
    expect(await world({ getRepoNameWithOwner: async () => null }).run("wait", "7", SHA)).toBe(1);
    expect(await w.run("wait", "7")).toBe(1);
  });
});

test("review-rerun help and an unknown word", async () => {
  const w = world();
  expect(await w.run()).toBe(0);
  expect(w.said()).toContain("Usage:");
  expect(await w.run("retry")).toBe(1);
  expect(w.said()).toContain("Unknown subcommand: retry");
});
