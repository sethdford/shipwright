import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityMemoryStore } from "./durability-memory-store";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("DurabilityMemoryStore", () => {
  test("persists post-merge feedback into Durability RunJournal and recalls reinforced lessons across reopen", async () => {
    env = createTestEnv();
    const dbPath = join(env.stateDir, "durability.db");

    {
      using db = SqliteDurability.open(dbPath);
      const store = new DurabilityMemoryStore(db, () => "2026-12-17T03:00:00Z");
      await store.recordFeedback({
        id: "inc-1",
        kind: "production_incident",
        areaPrefix: "src/adapters/process",
        symptom: "TypeError stream.getReader on fast child exit",
        preventiveRule: "Guard stdout/stderr stream getters before reading",
        labels: ["process", "bun"],
        occurredAt: "2026-12-17T03:00:00Z",
      });
      await store.recordFeedback({
        id: "inc-2",
        kind: "production_incident",
        areaPrefix: "src/adapters/process",
        symptom: "Empty stderr on fast exit",
        preventiveRule: "Guard stdout/stderr stream getters before reading",
        labels: ["linux"],
        occurredAt: "2026-12-17T03:05:00Z",
      });
    }

    using reopened = SqliteDurability.open(dbPath);
    const store2 = new DurabilityMemoryStore(reopened);
    const recalled = await store2.recallForIssue(
      ["src/adapters/process/bun-process-runner.ts"],
      ["bun"],
    );
    expect(recalled.length).toBe(1);
    expect(recalled[0]?.occurrences).toBe(2);
    expect(recalled[0]?.confidence).toBeGreaterThanOrEqual(0.95);
  });
});
