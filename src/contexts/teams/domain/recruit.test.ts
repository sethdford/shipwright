import { describe, expect, test } from "bun:test";
import { BUILTIN_ROLES, composeTeam, matchRole } from "./recruit";

describe("teams recruit domain", () => {
  test("provides 10 canonical built-in roles", () => {
    expect(BUILTIN_ROLES.length).toBe(10);
    expect(BUILTIN_ROLES.some((r) => r.id === "architect")).toBe(true);
    expect(BUILTIN_ROLES.some((r) => r.id === "security-auditor")).toBe(true);
  });

  test("matches roles deterministically by task intent", () => {
    expect(matchRole("Design system architecture").role.id).toBe("architect");
    expect(matchRole("Security vulnerability audit").role.id).toBe("security-auditor");
    expect(matchRole("Build new feature").role.id).toBe("builder");
    expect(matchRole("Write unit tests").confidence).toBeGreaterThan(0.6);
  });

  test("composes teams with security auditor for security tasks", () => {
    const team = composeTeam("Security auth audit and patch");
    expect(team.members.some((m) => m.id === "security-auditor")).toBe(true);
    expect(team.members.some((m) => m.id === "builder")).toBe(true);
    expect(team.estimatedCostUsd).toBeGreaterThan(0);
  });
});
