import { describe, expect, test } from "bun:test";
import { parseResumeFacts, resumeStageStatuses } from "./pipeline-resume";
import type { StageDefinition, StageId } from "./pipeline-types";

const stages: StageDefinition[] = (
  ["intake", "plan", "build", "test", "review", "pr"] satisfies StageId[]
).map((id) => ({ id, enabled: true, gate: "auto", config: {} }));
const FACTS = { testsPassed: true, reviewApproved: true, prUrl: "https://github.com/o/r/pull/1" };

describe("resumeStageStatuses", () => {
  test("runs a failed or interrupted stage again, and everything after it", () => {
    for (const stuck of ["failed", "running"] as const) {
      const out = resumeStageStatuses(
        stages,
        { intake: "complete", plan: "skipped", build: stuck, test: "complete", review: "complete" },
        FACTS,
      );
      expect(out).toEqual({
        intake: "complete",
        plan: "skipped",
        build: "pending",
        test: "pending",
        review: "pending",
        pr: "pending",
      });
    }
  });

  test("runs a complete stage again when its result was lost", () => {
    const saved = { intake: "complete", plan: "complete", build: "complete", test: "complete" };
    const out = resumeStageStatuses(stages, saved as never, {});
    expect(out.build).toBe("complete");
    expect(out.test).toBe("pending");
  });

  test("keeps waiting for an approval", () => {
    const out = resumeStageStatuses(stages, { intake: "complete", plan: "waiting_approval" }, {});
    expect(out.plan).toBe("waiting_approval");
    expect(out.build).toBe("pending");
  });
});

test("parseResumeFacts drops fields of the wrong type", () => {
  expect(
    parseResumeFacts({ testsPassed: "yes", reviewApproved: true, prUrl: 4, issueLabels: ["a"] }),
  ).toEqual({ reviewApproved: true, issueLabels: ["a"] });
});

test("a route that was tampered with is dropped, a whole one is kept", () => {
  const route = { tier: "l" as const, attempts: 3, budgetUsd: 30 };
  expect(parseResumeFacts({ route, earlierCostUsd: 1.5 })).toEqual({ route, earlierCostUsd: 1.5 });
  for (const bad of [
    null,
    { ...route, tier: "huge" },
    { ...route, attempts: -1 },
    { ...route, attempts: 1.5 },
    { ...route, budgetUsd: "30" },
  ]) {
    expect(parseResumeFacts({ route: bad, earlierCostUsd: -1 })).toEqual({});
  }
});
