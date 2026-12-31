import { describe, expect, test } from "bun:test";
import {
  extractIssueDependencies,
  isHeld,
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
      { nowEpochSec: now, effort: "xs", blocksOthers: true, priorMemoryResult: "success" },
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
      { nowEpochSec: now, effort: "xl", isBlocked: true },
    );
    expect(blocked.score).toBe(0);
  });

  test("reads the priority labels that `triage label` writes, and puts quick work first", () => {
    const score = (label: string, effort: "xs" | "m" | "xl") =>
      scoreIssue({ number: 1, title: "x", body: "", labels: [label] }, { nowEpochSec: 0, effort });
    expect(score("priority:urgent", "m").priority).toBe(30);
    expect(score("priority:high", "m").priority).toBe(20);
    expect(score("priority/low", "m").priority).toBe(5);
    expect(score("highlight", "m").priority).toBe(0);
    expect(["xs", "m", "xl"].map((e) => score("x", e as "m").complexity)).toEqual([20, 10, 0]);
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

  const base = {
    autoTemplate: true,
    defaultTemplate: "autonomous",
    labels: ["feature"],
    templateMap: { "hotfix|incident": "hotfix", security: "enterprise" },
  };
  const did = (sampleSize: number, successRate: number) => ({ sampleSize, successRate });

  test("a person's template_map comes first, and nothing is chosen while auto_template is off", () => {
    const hotfix = { ...base, labels: ["incident"] };
    expect(selectPipelineTemplate(hotfix)).toBe("hotfix");
    expect(selectPipelineTemplate({ ...hotfix, autoTemplate: false })).toBe("autonomous");
  });

  test("an issue that waits for a person is not picked up, unless auto_watch lets patrols in", () => {
    const patrol = { label: "auto-patrol", autoWatch: false };
    expect(isHeld(["shipwright", "bug"], patrol)).toBe(false);
    for (const label of ["in-progress", "shipwright-stuck", "auto-patrol"])
      expect(isHeld(["shipwright", label], patrol)).toBe(true);
    expect(isHeld(["shipwright", "auto-patrol"], { ...patrol, autoWatch: true })).toBe(false);
  });

  test("bad recent work brings more checks, good recent work never fewer", () => {
    const choose = (more: object) => selectPipelineTemplate({ ...base, ...more });
    expect(choose({ quality: { avgScore: 90, criticalFindings: 1 } })).toBe("enterprise");
    expect(choose({ quality: { avgScore: 50, criticalFindings: 0 } })).toBe("full");
    expect(choose({ quality: { avgScore: 95, criticalFindings: 0 } })).toBe("autonomous");
  });

  test("an urgent security issue is not sent through a pipeline without a review", () => {
    const labels = ["urgent", "security"];
    expect(selectPipelineTemplate({ ...base, labels, templateMap: {} })).toBe("autonomous");
  });

  test("follows earlier runs only when a reviewed template clearly did better", () => {
    const learned = (weights: Record<string, ReturnType<typeof did>>) =>
      selectPipelineTemplate({ ...base, weights });
    expect(learned({ autonomous: did(20, 0.4), tdd: did(20, 0.8) })).toBe("tdd");
    // Five runs on each side can differ that much by luck.
    expect(learned({ autonomous: did(5, 0.4), tdd: did(5, 0.8) })).toBe("autonomous");
    expect(learned({ autonomous: did(5, 0.4), tdd: did(2, 1) })).toBe("autonomous");
    expect(learned({ autonomous: did(20, 0.8), tdd: did(20, 0.8) })).toBe("autonomous");
    expect(learned({ autonomous: did(5, 0.4), fast: did(20, 1) })).toBe("autonomous");
    expect(learned({ tdd: did(20, 0.8) })).toBe("autonomous");
  });
});
