import { describe, expect, test } from "bun:test";
import type { DaemonEvent } from "./daemon-metrics";
import {
  evaluateDoraDegradation,
  evaluateRecurringFailures,
  evaluateRetryExhaustion,
  evaluateUntestedScripts,
  patrolBuildLabels,
} from "./daemon-patrol";

describe("daemon-patrol", () => {
  test("patrolBuildLabels includes patrol label, check label, and optional watch label", () => {
    expect(patrolBuildLabels("auto-patrol", "dora-degradation", false, "shipwright")).toEqual([
      "auto-patrol",
      "dora-degradation",
    ]);
    expect(patrolBuildLabels("auto-patrol", "dora-degradation", true, "shipwright")).toEqual([
      "auto-patrol",
      "dora-degradation",
      "shipwright",
    ]);
  });

  test("evaluateRecurringFailures flags patterns at or above threshold", () => {
    const findings = evaluateRecurringFailures(
      [
        { pattern: "test timeout", stage: "test", seenCount: 4, seenAt: [40, 30, 20, 10] },
        { pattern: "minor flake", stage: "build", seenCount: 1, seenAt: [40] },
      ],
      3,
      ["auto-patrol"],
    );
    expect(findings.length).toBe(1);
    expect(findings[0]?.check).toBe("recurring-failure");
    expect(findings[0]?.provenFrom).toBe(20);
  });

  test("evaluateDoraDegradation flags CFR regression from prior week to current week", () => {
    const now = 1_760_000_000;
    const prevWeek = now - 10 * 86400;
    const events: DaemonEvent[] = [
      { type: "pipeline.completed", tsEpoch: prevWeek, result: "success", durationS: 100 },
      { type: "pipeline.completed", tsEpoch: prevWeek + 10, result: "success", durationS: 100 },
      { type: "pipeline.completed", tsEpoch: prevWeek + 20, result: "success", durationS: 100 },
      { type: "pipeline.completed", tsEpoch: now - 100, result: "failure", durationS: 100 },
      { type: "pipeline.completed", tsEpoch: now - 90, result: "failure", durationS: 100 },
      { type: "pipeline.completed", tsEpoch: now - 80, result: "success", durationS: 100 },
    ];
    const finding = evaluateDoraDegradation(events, now, ["auto-patrol"]);
    expect(finding).not.toBeNull();
    expect(finding?.check).toBe("dora-degradation");
  });

  test("evaluateUntestedScripts flags scripts without matching -test.sh file", () => {
    const finding = evaluateUntestedScripts(
      ["sw-foo.sh", "sw-foo-test.sh", "sw-bar.sh"],
      ["auto-patrol"],
    );
    expect(finding).not.toBeNull();
    expect(finding?.body).toContain("sw-bar.sh");
    expect(finding?.body).not.toContain("sw-foo.sh");
  });

  test("evaluateRetryExhaustion flags recent retry-exhausted runs at or above threshold", () => {
    const now = 1_760_000_000;
    const events: DaemonEvent[] = [
      { type: "daemon.retry_exhausted", tsEpoch: now - 500, issue: 42 },
      { type: "daemon.reap", decision: "escalate", tsEpoch: now - 400, issue: 99 },
      { type: "daemon.reap", decision: "retry", tsEpoch: now - 300, issue: 7 },
    ];
    const finding = evaluateRetryExhaustion(events, 2, now, ["auto-patrol"]);
    expect(finding).not.toBeNull();
    expect(finding?.body).toContain("#42");
    expect(finding?.body).toContain("#99");
    expect(finding?.body).not.toContain("#7");
  });
});
