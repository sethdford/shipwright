import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { modelOf } from "../../testing/repo-model-fixture";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityModelStore, repoModelRunId } from "./durability-model-store";
import { appendStateEntry } from "./state-lease";

let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

describe("DurabilityModelStore", () => {
  test("round-trips a model keyed by its root across reopen", async () => {
    env = createTestEnv();
    const dbPath = join(env.stateDir, "durability.db");
    const model = modelOf({ "src/a.ts": "export function a() {}\n" });
    {
      using durability = SqliteDurability.open(dbPath);
      const store = new DurabilityModelStore(durability);
      expect(await store.load("/repo")).toBeUndefined();
      expect((await store.save(model)).ok).toBe(true);
    }
    {
      using durability = SqliteDurability.open(dbPath);
      const store = new DurabilityModelStore(durability);
      expect(await store.load("/repo")).toEqual(model);
      expect(await store.load("/other")).toBeUndefined();
    }
  });

  test("an older-schema or foreign entry reads as no model", async () => {
    env = createTestEnv();
    using durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const store = new DurabilityModelStore(durability);
    await store.save(modelOf({}));
    await appendStateEntry(durability, repoModelRunId("/repo"), "repomodel.snapshot", "t", {
      schema: 99,
    });
    expect(await store.load("/repo")).toBeUndefined();
  });
});
