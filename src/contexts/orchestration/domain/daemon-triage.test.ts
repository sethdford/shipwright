import { describe, expect, test } from "bun:test";
import {
  extractIssueDependencies,
  isPriorityLaneIssue,
  scoreIssue,
  selectPipelineTemplate,
  sortByPriority,
} from "./daemon-triage";

describe("daemon-triage", () => {
  test("extractIssueDependencies finds deduplicated sorted issue numbers", () => {
    expect(extractIssueDependencies("depends on #42, blocked by #7 and after #42")).toEqual([
      7, 42,
    ]);
    expect(extractIssueDependencies("no deps here")).toEqual([]);
  });

  test("scoreIssue scores priority, age, complexity, dependencies, type, and memory", () => {
    const now = 1_760_000_000;
    const oldCreated = new Date((now - 8 * 86400) * 1000).toISOString();
    const high = scoreIssue(
      {
        number: 1,
        title: "Fix auth",
        body: "Small fix",
        labels: ["p0", "security"],
        createdAt: oldCreated,
      },
      { nowEpochSec: now, blocksOthers: true, priorMemoryResult: "success" },
    );
    expect(high.priority).toBe(30);
    expect(high.age).toBe(15);
    expect(high.complexity).toBe(20);
    expect(high.dependency).toBe(15);
    expect(high.type).toBe(10);
    expect(high.memory).toBe(10);
    expect(high.score).toBe(100);

    const blocked = scoreIssue(
      { number: 2, title: "Later", body: "x".repeat(1200), labels: [] },
      { nowEpochSec: now, isBlocked: true },
    );
    expect(blocked.score).toBe(0);
  });

  test("sortByPriority orders issues by configured priorityLabels", () => {
    const issues = [
      { number: 1, labels: ["low"] },
      { number: 2, labels: ["p0"] },
      { number: 3, labels: ["high"] },
    ];
    const sorted = sortByPriority(issues, ["p0", "high", "low"]);
    expect(sorted.map((i) => i.number)).toEqual([2, 3, 1]);
  });

  test("isPriorityLaneIssue matches case-insensitively", () => {
    expect(isPriorityLaneIssue(["Hotfix", "shipwright"], ["hotfix", "p0"])).toBe(true);
    expect(isPriorityLaneIssue(["feature"], ["hotfix", "p0"])).toBe(false);
  });

  test("selectPipelineTemplate applies templateMap, quality memory, CFR, weights, and score", () => {
    const base = {
      autoTemplate: true,
      defaultTemplate: "autonomous",
      templateMap: { "hotfix|incident": "hotfix", security: "enterprise" },
    };
    expect(
      selectPipelineTemplate({ ...base, autoTemplate: false, labels: ["hotfix"], score: 90 }),
    ).toBe("autonomous");
    expect(selectPipelineTemplate({ ...base, labels: ["incident"], score: 10 })).toBe("hotfix");
    expect(
      selectPipelineTemplate({
        ...base,
        labels: ["feature"],
        score: 80,
        quality: { avgScore: 90, criticalFindings: 1 },
      }),
    ).toBe("enterprise");
    expect(
      selectPipelineTemplate({ ...base, labels: ["feature"], score: 80, recentCfrPct: 45 }),
    ).toBe("enterprise");
    expect(
      selectPipelineTemplate({
        ...base,
        labels: ["feature"],
        score: 50,
        weights: {
          fast: { sampleSize: 5, successRate: 0.9 },
          full: { sampleSize: 5, successRate: 0.5 },
        },
      }),
    ).toBe("fast");
    expect(selectPipelineTemplate({ ...base, labels: [], score: 75 })).toBe("fast");
    expect(selectPipelineTemplate({ ...base, labels: [], score: 45 })).toBe("standard");
    expect(selectPipelineTemplate({ ...base, labels: [], score: 20 })).toBe("full");
  });
});
