import { describe, expect, test } from "bun:test";
import type { PipelineState } from "./pipeline-types";
import { classifyRunOutcome, describeRunOutcome } from "./run-outcome";

const run = (over: Partial<PipelineState>) =>
  ({ status: "complete", prUrl: "", ...over }) as PipelineState;
const PR = "https://github.com/o/r/pull/9215";

describe("classifyRunOutcome", () => {
  test("only a merge GitHub confirmed counts as merged", () => {
    expect(classifyRunOutcome(run({ prUrl: PR, mergeConfirmed: true }))).toBe("merged");
    expect(classifyRunOutcome(run({ prUrl: PR }))).toBe("pr_open");
    expect(classifyRunOutcome(run({}))).toBe("finished_without_merge");
  });

  test("a PR left open by a failed stage is not a failure before the PR", () => {
    expect(classifyRunOutcome(run({ status: "failed", prUrl: PR }))).toBe("pr_open");
    expect(classifyRunOutcome(run({ status: "failed" }))).toBe("failed");
    expect(classifyRunOutcome(run({ status: "waiting_approval", prUrl: PR }))).toBe(
      "waiting_for_person",
    );
  });

  test("a refused account or the network is not the change's fault", () => {
    expect(classifyRunOutcome(run({ status: "failed", agentFailure: "auth" }))).toBe(
      "infra_blocked",
    );
    expect(classifyRunOutcome(run({ status: "failed", agentFailure: "max_turns" }))).toBe("failed");
  });

  test("the summary line names the outcome and the PR", () => {
    expect(describeRunOutcome(run({ status: "failed", prUrl: PR }))).toBe(
      `Run outcome: the PR is open, not merged (${PR})`,
    );
    const waits = { status: "waiting_approval" } as const;
    expect(describeRunOutcome(run({ ...waits, prUrl: PR }))).toContain("the PR waits for a person");
    expect(describeRunOutcome(run(waits))).toBe(
      "Run outcome: the run waits for a person; no PR yet",
    );
  });
});
