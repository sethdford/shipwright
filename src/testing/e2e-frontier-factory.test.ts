import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqliteDurability } from "../adapters/durability/sqlite";
import { DurabilityMemoryStore } from "../adapters/state/durability-memory-store";
import { selectAffectedTests } from "../contexts/intelligence";
import { renderLessonsPromptSection } from "../contexts/learning";
import {
  gateFactoryEval,
  renderFactoryEvalMarkdown,
  summarizeFactoryEval,
} from "../contexts/quality";
import { createTestEnv, type TestEnv } from "./test-env";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("Frontier Closed-Loop Factory E2E", () => {
  test("post-merge revert -> durable memory -> prompt recall -> semantic test selection -> eval promotion gate", async () => {
    env = createTestEnv();
    using durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const memory = new DurabilityMemoryStore(durability, () => "2026-12-17T03:50:00Z");

    // 1. Post-merge revert writes a durable lesson into Durability RunJournal
    await memory.recordFeedback({
      id: "revert-404",
      kind: "revert",
      areaPrefix: "src/auth",
      symptom: "JWT expiry clock skew rejected valid tokens",
      preventiveRule: "Always allow 30s clock skew leeway when validating JWT exp/nbf",
      labels: ["security", "auth"],
      occurredAt: "2026-12-17T03:50:00Z",
    });

    // 2. Next issue touching src/auth recalls the verified lesson into planning prompt
    const recalled = await memory.recallForIssue(["src/auth/jwt.ts"], ["security"]);
    expect(recalled.length).toBe(1);
    const brief = renderLessonsPromptSection(recalled);
    expect(brief).toContain("30s clock skew leeway");

    // 3. Semantic test selector narrows verification to direct + transitive auth tests
    const selection = selectAffectedTests(
      ["src/auth/jwt.ts"],
      [
        { from: "src/api/guard.ts", to: "src/auth/jwt.ts" },
        { from: "src/api/guard.test.ts", to: "src/api/guard.ts" },
      ],
      [
        "src/auth/jwt.ts",
        "src/auth/jwt.test.ts",
        "src/api/guard.ts",
        "src/api/guard.test.ts",
        "src/ui/a.test.ts",
        "src/ui/b.test.ts",
        "src/ui/c.test.ts",
        "src/ui/d.test.ts",
        "src/ui/e.test.ts",
        "src/ui/f.test.ts",
      ],
    );
    expect(selection.fallbackToFullSuite).toBe(false);
    expect(selection.selectedTests).toEqual(["src/api/guard.test.ts", "src/auth/jwt.test.ts"]);
    expect(selection.estimatedTimeSavingsPct).toBeGreaterThanOrEqual(70);

    // 4. Closed-loop factory eval verifies the new policy beats baseline and promotes
    const baseline = summarizeFactoryEval([
      {
        caseId: "auth-1",
        passed: false,
        attemptsUsed: 2,
        selfHealCycles: 2,
        holdoutPassed: false,
        costUsd: 2.4,
        leadTimeMs: 180_000,
      },
      {
        caseId: "auth-2",
        passed: true,
        attemptsUsed: 1,
        selfHealCycles: 0,
        holdoutPassed: true,
        costUsd: 1.4,
        leadTimeMs: 90_000,
      },
    ]);
    const candidate = summarizeFactoryEval([
      {
        caseId: "auth-1",
        passed: true,
        attemptsUsed: 1,
        selfHealCycles: 0,
        holdoutPassed: true,
        costUsd: 0.9,
        leadTimeMs: 42_000,
      },
      {
        caseId: "auth-2",
        passed: true,
        attemptsUsed: 1,
        selfHealCycles: 0,
        holdoutPassed: true,
        costUsd: 0.8,
        leadTimeMs: 38_000,
      },
    ]);

    const gate = gateFactoryEval(candidate, baseline);
    expect(gate.verdict).toBe("promote");
    expect(renderFactoryEvalMarkdown(gate)).toContain("PROMOTE");
  });
});
