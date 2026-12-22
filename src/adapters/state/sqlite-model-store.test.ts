import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { modelOf } from "../../testing/repo-model-fixture";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteModelStore } from "./sqlite-model-store";

let env: TestEnv;
let file: string;
let store: SqliteModelStore;
beforeEach(() => {
  env = createTestEnv();
  file = join(env.stateDir, "deep", "repo-model.db");
  store = new SqliteModelStore(file);
});
afterEach(() => env.cleanup());

const big = (root: string, text = "export function a() {}\n") =>
  modelOf({ "src/a.ts": text.repeat(2000) }, { root });

test("gives back the newest model of a checkout, and none of another one", async () => {
  expect(await store.load("/repo")).toBeUndefined();
  await store.save(modelOf({ "src/old.ts": "" }));
  const model = modelOf({ "src/a.ts": "export function a() {}\n" });
  expect((await store.save(model)).ok).toBe(true);
  expect(await new SqliteModelStore(file).load("/repo")).toEqual(model);
  expect(await store.load("/other")).toBeUndefined();
});

test("does not grow, however often a model is saved and in however many checkouts", async () => {
  for (let i = 0; i < 10; i++) await store.save(big(`/clone-${i}`));
  const full = statSync(file).size;
  for (let i = 10; i < 60; i++) await store.save(big(`/clone-${i % 20}`));
  expect(statSync(file).size).toBeLessThan(full * 1.5);
  expect(await store.load("/clone-19")).toBeDefined();
  expect(await store.load("/clone-0")).toBeUndefined();
});

test("a model of an older version, or a broken file, reads as none", async () => {
  await store.save(modelOf({}));
  const db = new Database(file);
  db.run("UPDATE models SET data = json_set(data, '$.schema', 99)");
  db.close();
  expect(await store.load("/repo")).toBeUndefined();
  writeFileSync(file, "not a database".repeat(100));
  expect(await store.load("/repo")).toBeUndefined();
  expect((await store.save(modelOf({}))).ok).toBe(false);
});
