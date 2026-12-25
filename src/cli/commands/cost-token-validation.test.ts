import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

async function run(store: DurabilityCostStore, args: string[]) {
  const io = captureIO();
  const code = await costCommand.run(
    args,
    commandContext(io, undefined, {}, undefined, { cost: store }),
  );
  return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}

async function entries(store: DurabilityCostStore): Promise<number> {
  const r = await run(store, ["show", "--json"]);
  return JSON.parse(r.out).entries;
}

function open() {
  env = createTestEnv();
  const db = SqliteDurability.open(join(env.stateDir, "durability.db"));
  const store = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));
  return { db, store };
}

describe("cost token count validation", () => {
  const badRecords: Array<[string[], string]> = [
    [["record", "abc", "100", "haiku", "build"], "abc"],
    [["record", "100", "1.5", "haiku", "build"], "1.5"],
    [["record", "-5", "100", "haiku", "build"], "-5"],
    [["record", "100", "xyz", "haiku", "build"], "xyz"],
  ];

  for (const [args, bad] of badRecords) {
    test(`AC-1: record ${args.slice(1, 3).join(" ")} is rejected and shows '${bad}'`, async () => {
      const { db, store } = open();
      using _db = db;
      const r = await run(store, args);
      expect(r.code).not.toBe(0);
      expect(r.err).toContain(bad);
    });

    test(`AC-2: record ${args.slice(1, 3).join(" ")} saves no entry`, async () => {
      const { db, store } = open();
      using _db = db;
      expect((await run(store, ["record", "10", "10", "haiku", "build"])).code).toBe(0);
      await run(store, args);
      expect(await entries(store)).toBe(1);
    });
  }

  const badCalcs: Array<[string[], string]> = [
    [["calculate", "abc", "100", "haiku"], "abc"],
    [["calculate", "100", "x", "haiku"], "x"],
    [["calculate", "1.5", "100", "haiku"], "1.5"],
    [["calculate", "-3", "100", "haiku"], "-3"],
  ];

  for (const [args, bad] of badCalcs) {
    test(`AC-3: calculate ${args.slice(1, 3).join(" ")} is rejected and shows '${bad}'`, async () => {
      const { db, store } = open();
      using _db = db;
      const r = await run(store, args);
      expect(r.code).not.toBe(0);
      expect(r.err).toContain(bad);
      expect(r.out).not.toMatch(/^\d+\.\d+$/m);
    });
  }

  test("AC-4: record with zero counts is saved", async () => {
    const { db, store } = open();
    using _db = db;
    const r = await run(store, ["record", "0", "0", "sonnet", "build"]);
    expect(r.code).toBe(0);
    expect(await entries(store)).toBe(1);
  });

  test("AC-4: calculate with zero and normal counts succeeds", async () => {
    const { db, store } = open();
    using _db = db;
    const a = await run(store, ["calculate", "0", "100", "haiku"]);
    expect(a.code).toBe(0);
    expect(a.out).toMatch(/\d/);
    const b = await run(store, ["calculate", "50000", "10000", "opus"]);
    expect(b.code).toBe(0);
    expect(b.out).toContain("0.5000");
  });
});
