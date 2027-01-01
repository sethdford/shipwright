import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { mergeRecordOf } from "./merge-record-file";

let env: TestEnv;
beforeEach(() => {
  env = createTestEnv();
});
afterEach(() => env.cleanup());

const port = (mode?: string) => mergeRecordOf({ HOME: env.home, SHIPWRIGHT_MERGE_RIGHT: mode });

test("the record is read from the state folder when there is one", async () => {
  expect(await port()?.read()).toBeNull();
  mkdirSync(join(env.stateDir, "record"));
  writeFileSync(join(env.stateDir, "record", "merge-record.json"), "{}");
  expect(await port()?.read()).toBe("{}");
});

test("the switch turns the rule off or makes the record a must, and a typo is no way around it", () => {
  expect(port("off")).toBeUndefined();
  expect(port()?.required).toBe(false);
  expect(port("auto")?.required).toBe(false);
  expect(port("required")?.required).toBe(true);
  expect(port("of")?.required).toBe(true);
});
