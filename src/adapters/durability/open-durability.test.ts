import { afterEach, describe, expect, test } from "bun:test";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { connectDurability, resolveDurabilityConfig } from "./open-durability";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("resolveDurabilityConfig and connectDurability", () => {
  test("defaults to M1 local SQLite under isolated stateDir", async () => {
    env = createTestEnv();
    const cfg = resolveDurabilityConfig({ HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir });
    expect(cfg.ok).toBe(true);
    if (!cfg.ok) return;
    expect(cfg.value.mode).toBe("m1");
    expect(cfg.value.backend).toBe("sqlite");

    const opened = await connectDurability({ HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.value.backend).toBe("sqlite");
    await opened.value.close();
  });

  test("resolves M3 Postgres when SHIPWRIGHT_DATABASE_URL is set and fails closed when missing", () => {
    const pg = resolveDurabilityConfig({
      SHIPWRIGHT_DATABASE_URL: "postgresql://sw:secret@db.internal:5432/shipwright",
    });
    expect(pg.ok).toBe(true);
    if (pg.ok) {
      expect(pg.value.mode).toBe("m3");
      expect(pg.value.backend).toBe("postgres");
    }

    const missing = resolveDurabilityConfig({ SHIPWRIGHT_MODE: "m3" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("SHIPWRIGHT_DATABASE_URL");

    const invalid = resolveDurabilityConfig({ SHIPWRIGHT_MODE: "m9" });
    expect(invalid.ok).toBe(false);
  });
});
