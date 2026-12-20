import { describe, expect, test } from "bun:test";
import {
  compilePlanMilestones,
  evaluateSgvrSkeletonRate,
  scoreIssueAmbiguity,
} from "./sgvr-clarity";

describe("SGVR Sub-Goal Milestones & Active Ambiguity Entropy Gate (arXiv:2612.26814)", () => {
  test("halts vague under-specified issues with 1-3 ranked high-information-gain questions", () => {
    const vagueIssue =
      "Make the user API endpoint fast and clean, handle errors properly, TBD on caching.";
    const report = scoreIssueAmbiguity(vagueIssue, 0.45);
    expect(report.verdict).toBe("ASK_CLARIFICATION");
    expect(report.entropyScore).toBeGreaterThan(0.45);
    expect(report.questions.length).toBeGreaterThanOrEqual(1);
    expect(report.questions.length).toBeLessThanOrEqual(3);
    expect(report.questions[0]?.informationGain).toBeGreaterThanOrEqual(
      report.questions[report.questions.length - 1]?.informationGain ?? 0,
    );
  });

  test("allows crisp spec-backed issues to proceed with zero clarification delay", () => {
    const crispIssue = [
      "# Rate Limit API Endpoint",
      "- [ ] REQ-001: Endpoint must enforce max 100 requests per minute per authenticated user role.",
      "- [ ] REQ-002: Reject unauthenticated callers with HTTP 401 and exceeded quotas with HTTP 429 error.",
    ].join("\n");
    const report = scoreIssueAmbiguity(crispIssue, 0.45);
    expect(report.verdict).toBe("PROCEED");
    expect(report.entropyScore).toBeLessThanOrEqual(0.45);
    expect(report.questions).toEqual([]);
  });

  test("compiles plan.md into executable SGVR milestones and catches mid-run drift", () => {
    const planMd = [
      "# Implementation Plan",
      "- [ ] Compile Z3 spec invariants for quota ceiling",
      "- [ ] Add file src/rate-limit.ts with TypeScript schema interfaces",
      "- [ ] Run unit tests proving 429 boundary rejection",
      "- [ ] Polish changelog notes (optional)",
    ].join("\n");
    const milestones = compilePlanMilestones(planMd);
    expect(milestones.length).toBe(4);
    expect(milestones[0]?.checkKind).toBe("spec");
    expect(milestones[1]?.checkKind).toBe("typecheck");
    expect(milestones[2]?.checkKind).toBe("test");
    expect(milestones[3]?.required).toBe(false);

    const onTrack = evaluateSgvrSkeletonRate(milestones, [
      { id: "M-001", passed: true },
      { id: "M-002", passed: true },
      { id: "M-003", passed: true },
      { id: "M-004", passed: true },
    ]);
    expect(onTrack.verdict).toBe("ON_TRACK");
    expect(onTrack.skeletonVerificationRate).toBe(1);

    const drifted = evaluateSgvrSkeletonRate(milestones, [
      { id: "M-001", passed: true },
      { id: "M-002", passed: false },
      { id: "M-003", passed: true },
      { id: "M-004", passed: true },
    ]);
    expect(drifted.verdict).toBe("DRIFT_DETECTED");
    expect(drifted.failedMilestoneIds).toEqual(["M-002"]);
  });
});
