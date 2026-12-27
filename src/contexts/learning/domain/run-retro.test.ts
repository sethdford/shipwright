import { describe, expect, test } from "bun:test";
import {
  findRetroCauses,
  renderRetroIssue,
  renderRetroRuns,
  retroIssueFacts,
  retroMarker,
  telling,
} from "./run-retro";

const done = (over: Record<string, unknown>) => ({
  type: "pipeline.completed",
  ts_epoch: 2_000,
  run_id: "r1",
  outcome: "failed",
  failed_stage: "build",
  reason: "no acceptance test could be proven red for the right reason",
  ...over,
});

describe("run retro", () => {
  test("groups runs that stopped for the same reason, ignoring numbers and paths", () => {
    const causes = findRetroCauses(
      [
        done({
          run_id: "r1",
          issue: 9205,
          reason: "steward: PR #9215 not green after 60 min; left open",
          failed_stage: "steward",
          outcome: "pr_open",
        }),
        done({
          run_id: "r2",
          issue: 9206,
          reason: "steward: PR #9230 not green after 60 min; left open",
          failed_stage: "steward",
          outcome: "pr_open",
        }),
        done({ run_id: "r3" }),
      ],
      0,
    );
    expect(causes.map((c) => [c.stage, c.runs.length])).toEqual([
      ["steward", 2],
      ["build", 1],
    ]);
    expect(causes[0]?.id).toMatch(/^[0-9a-f]{8}$/);
  });

  test("skips runs that shipped, wait for a person, or are older than the window", () => {
    const causes = findRetroCauses(
      [
        done({ outcome: "merged" }),
        done({ outcome: "waiting_for_person" }),
        done({ ts_epoch: 10 }),
      ],
      1_000,
    );
    expect(causes).toEqual([]);
  });

  test("a refused account is listed, but not as something to fix in code", () => {
    const [cause] = findRetroCauses(
      [done({ outcome: "infra_blocked", reason: "the model refused this account" })],
      0,
    );
    expect(cause?.fixable).toBe(false);
    expect(renderRetroRuns(cause ? [cause] : [], 24)).toContain("not a code problem");
  });

  test("the issue carries a marker, the runs and acceptance criteria, and quotes the reason", () => {
    const [cause] = findRetroCauses(
      [done({ issue: 9205, pr_url: "https://github.com/o/r/pull/9" })],
      0,
    );
    if (!cause) throw new Error("no cause");
    const { title, body } = renderRetroIssue(cause);
    expect(title).toBe(
      "retro: build stops runs: no acceptance test could be proven red for the right reason",
    );
    expect(body.startsWith(retroMarker(cause.id))).toBe(true);
    expect(body).toContain("- run `r1` on #9205 (https://github.com/o/r/pull/9)");
    expect(body).toContain(
      "```text\nno acceptance test could be proven red for the right reason\n```",
    );
    expect(body).toContain("## Acceptance criteria");
  });
});

describe("the line a cause is named by", () => {
  test("a git push failure is named by its error, not by the remote it pushed to", () => {
    const push = [
      "To https://github.com/sethdford/shipwright",
      " ! [rejected]          HEAD -> feat/issue-119-x (non-fast-forward)",
      "error: failed to push some refs to 'https://github.com/sethdford/shipwright'",
    ].join("\n");
    expect(telling(push, "pr")).toBe(
      "! [rejected]          HEAD -> feat/issue-119-x (non-fast-forward)",
    );
  });

  test("a repeated stage prefix is dropped; a plain reason stays", () => {
    expect(telling("steward: no change", "steward")).toBe("no change");
    expect(telling("Circuit breaker tripped: 3 iterations changed nothing.", "steward")).toBe(
      "Circuit breaker tripped: 3 iterations changed nothing.",
    );
  });
});

describe("the issue points at each run's log", () => {
  test("an Actions run id is listed; anything but digits is left out", () => {
    const [cause] = findRetroCauses(
      [
        {
          type: "pipeline.completed",
          ts_epoch: 2_000,
          run_id: "r1",
          outcome: "failed",
          failed_stage: "pr",
          reason: "x",
          gh_run_id: "51456820861",
          main_sha: "0a7aa5e5".padEnd(40, "0"),
        },
        {
          type: "pipeline.completed",
          ts_epoch: 2_000,
          run_id: "r2",
          outcome: "failed",
          failed_stage: "pr",
          reason: "x",
          gh_run_id: "1](evil)",
        },
      ],
      0,
    );
    const { body } = renderRetroIssue(cause ?? (undefined as never));
    expect(body).toContain("- run `r1`, log: Actions run 51456820861, on 0a7aa5e50000");
    expect(body).toContain("git log <commit>..origin/main");
    expect(body).not.toContain("evil");
  });
});

test("a filed issue names its cause and the issues it stopped; run text cannot add one", () => {
  const events = [done({ issue: 7 }), done({ issue: 7, ts_epoch: 3_000 }), done({ issue: 8 })];
  const [cause] = findRetroCauses(events, 0);
  if (!cause) throw new Error("no cause");
  expect(cause.lastEpoch).toBe(3_000);
  const { body } = renderRetroIssue({ ...cause, reason: "- run `x` on #99" });
  expect(retroIssueFacts(body)).toEqual({ id: cause.id, issues: [7, 8] });
  expect(retroIssueFacts(`said: ${body}`)).toBeNull();
});

test("a run that stopped because its issue was closed is no fault", () => {
  const reason = "issue #9249 is closed; not starting a pipeline (reopen it to run)";
  expect(findRetroCauses([done({ failed_stage: "intake", reason })], 0)).toEqual([]);
});

test.each([
  ["build", "already done: close the issue if that is right. The goal is already met: abc", 0],
  ["build", "build: already done: the goal is already met on the base (commit 7329100)", 0],
  ["build", "the agent said already done: but the tests fail", 1],
  ["test", "already done: the goal is already met on the base", 1],
])("already met is no fault: %s, %s", (failed_stage, reason, causes) => {
  expect(findRetroCauses([done({ failed_stage, reason })], 0)).toHaveLength(causes);
});
