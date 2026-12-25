import { describe, expect, test } from "bun:test";
import {
  buildPmAnalysis,
  isStrategicCooldownActive,
  orchestratePmStages,
  parseStrategicProposals,
  recommendPmTeam,
} from "./pm-planner";

describe("planning pm-planner domain", () => {
  test("analyzes issues, recommends teams, and orchestrates stages", () => {
    const a = buildPmAnalysis("42", "Harden login", "Harden login", {
      kind: "unknown",
      points: 7,
      word: "complex",
      effort: "l",
      files: 2,
      risk: { level: "high", factors: ["security-sensitive"] },
      route: { template: "full", model: "opus" },
    });
    expect(a).toMatchObject({ complexity: 7, effort: "l", risk: "high", files_named: 2 });
    expect(a.characteristics.is_security).toBe(true);
    const team = recommendPmTeam(a);
    expect(team.roles).toContain("security-auditor");
    expect(team.template).toBe("full");
    const stages = orchestratePmStages(a);
    expect(stages[0]?.name).toBe("intake");
    expect(stages.find((s) => s.name === "build")?.model).toBe("opus");
  });

  test("enforces strategic cooldown and parses strategic proposals", () => {
    expect(isStrategicCooldownActive(null, 100000)).toBe(false);
    expect(isStrategicCooldownActive(99900, 100000)).toBe(true);
    expect(isStrategicCooldownActive(80000, 100000)).toBe(false);
    const parsed = parseStrategicProposals(
      "ISSUE_TITLE: Test improvement\nPRIORITY: P1\nCOMPLEXITY: standard\nSTRATEGY_AREA: P0: Reliability\nDESCRIPTION: Fix it\nACCEPTANCE: - Tests pass\n---",
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.title).toBe("Test improvement");
  });
});
