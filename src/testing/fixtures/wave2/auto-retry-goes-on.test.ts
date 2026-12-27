import { describe, expect, test } from "bun:test";
import {
  CATEGORIZE,
  type Fixture,
  NO_TIMEOUT,
  run,
  STRATEGY,
  stepNamed,
  withSandbox,
} from "./auto-retry-harness";

// ADR-0089: a retry goes on where the run stopped, and names the real cause. The steps are run for real.
const LOG = { logFailed: "npm test\nsome output\n", jobs: NO_TIMEOUT };
const line = (text: string) =>
  `pipeline\tRun Shipwright pipeline\t2026-12-27T01:02:03.1234567Z ${text}\n`;

function strategy(fx: Partial<Fixture>, category = "BUILD_FAILURE") {
  const all = { ...LOG, ...fx };
  return withSandbox(all, (env, sb) => run(env, sb, all, STRATEGY, { ERROR_CATEGORY: category }));
}

function lastError(logFailed: string) {
  const fx = { ...LOG, logFailed };
  return withSandbox(fx, (env, sb) => run(env, sb, fx, CATEGORIZE, {})).stdout;
}

describe("a retry goes on with the run that failed", () => {
  const kept = { name: "waiting-run-42", expired: false, workflow_run: { head_branch: "main" } };

  test("when that run kept itself", () => {
    const { code, out } = strategy({ kept: [kept] });
    expect([code, out.should_retry, out.resume_run]).toEqual([0, "true", "100"]);
  });

  test("and starts a new one when nothing was kept, it expired, or it is another branch's", () => {
    const gone = [
      [],
      [{ ...kept, expired: true }],
      [{ ...kept, workflow_run: { head_branch: "x" } }],
    ];
    for (const list of gone) {
      const { code, out } = strategy({ kept: list });
      expect([code, out.should_retry, out.resume_run]).toEqual([0, "true", ""]);
    }
  });

  test("the pipeline is told which run, and the issue too", () => {
    expect(stepNamed("Dispatch retry pipeline").run).toContain('-f resume_run="$RESUME_RUN"');
    expect(stepNamed("Post retry comment with root cause").run).toContain("goes on where the run");
  });
});

test("a closed issue gets no retry and no escalation", () => {
  for (const category of ["BUILD_FAILURE", "INVALID_INPUT"]) {
    const { code, out } = strategy({ issue: { state: "CLOSED" } }, category);
    expect([code, out.should_retry, out.skip_reason]).toEqual([0, "false", "closed"]);
  }
});

describe("the cause of a failure", () => {
  test("is what the pipeline said about the stage, not the last line with 'fail' in it", () => {
    const log =
      line("  ✗ Stage steward failed: PR #7 not green after 60 min; left open") +
      line("Pipeline failed with exit code 1 — failing job to trigger auto-retry");
    expect(lastError(log)).toContain(
      "Last error: steward: PR #7 not green after 60 min; left open\n",
    );
  });

  test("is else the last line that names an error, without GitHub's columns", () => {
    expect(lastError(line("error: disk is on fire") + line("done"))).toContain(
      "Last error: error: disk is on fire\n",
    );
  });
});
