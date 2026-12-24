import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { openDurability, resolveDurabilityConfig } from "./open-durability";

const URL = "postgresql://sw:secret@db.internal:5432/shipwright";

let world: TestEnv | undefined;
afterEach(() => {
  world?.cleanup();
  world = undefined;
});

function here(extra: Record<string, string> = {}): Record<string, string> {
  world = createTestEnv();
  return { HOME: world.home, SHIPWRIGHT_STATE_DIR: world.stateDir, ...extra };
}

describe("where the state of a deployment lives", () => {
  test("in a file on this machine, unless told otherwise", () => {
    const env = here();
    const path = join(env.SHIPWRIGHT_STATE_DIR as string, "durability.db");
    expect(resolveDurabilityConfig(env)).toEqual({
      ok: true,
      value: { mode: "m1", backend: "sqlite", path },
    });
    expect(resolveDurabilityConfig({ ...env, SHIPWRIGHT_MODE: "M2" })).toEqual({
      ok: true,
      value: { mode: "m2", backend: "sqlite", path },
    });
  });

  test("in Postgres whenever a database address is set", () => {
    const modeWith = (SHIPWRIGHT_MODE?: string) =>
      resolveDurabilityConfig({ SHIPWRIGHT_MODE, SHIPWRIGHT_DATABASE_URL: URL });
    expect(modeWith()).toEqual({ ok: true, value: { mode: "m3", backend: "postgres", url: URL } });
    expect(modeWith("m3")).toEqual(modeWith());
    expect(modeWith("m2")).toEqual({
      ok: true,
      value: { mode: "m2", backend: "postgres", url: URL },
    });
  });

  test.each([
    [{ SHIPWRIGHT_MODE: "m3" }, "needs SHIPWRIGHT_DATABASE_URL"],
    [{ SHIPWRIGHT_MODE: "m9" }, "expected m1, m2, or m3"],
    [{ SHIPWRIGHT_DATABASE_URL: "mysql://sw:secret@db/x" }, "must start with postgres://"],
  ])("%p is an error, never the local file", (env, message) => {
    const config = resolveDurabilityConfig(env);
    expect(config.ok ? "" : config.error).toContain(message);
    expect(config.ok ? "" : config.error).not.toContain("secret");
    expect(() => openDurability(env)).toThrow(message);
  });
});

test("the local store works at once", async () => {
  const store = openDurability(here());
  expect(await store.journal.read("daemon:events")).toEqual({ ok: true, value: [] });
  await store.close();
});

test("a database that can't be reached fails the call and does not tell the password", async () => {
  const store = openDurability({ SHIPWRIGHT_DATABASE_URL: "postgres://sw:secret@127.0.0.1:1/db" });
  const read = await store.journal.read("daemon:events");
  expect(read.ok).toBe(false);
  const message = read.ok ? "" : read.error.message;
  expect(message).toContain("the shared database is not available");
  expect(message).not.toContain("secret");
  await store.close();
});
