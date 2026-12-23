import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { FsVitalsStore } from "./fs-vitals-store";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

const runner: ProcessRunner = {
  run: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
};

async function stats(lines: readonly string[], raw?: string) {
  env = createTestEnv();
  const file = join(env.root, "error-log.jsonl");
  writeFileSync(file, raw ?? lines.map((l) => `${l}\n`).join(""));
  return new FsVitalsStore(runner, env.home, env.root).readErrorStats(file);
}

const hookLine = (type: string, error: string) =>
  JSON.stringify({
    timestamp: "2026-01-01T00:00:00Z",
    command: "bun test",
    error,
    type,
    exit_code: 1,
  });

describe("FsVitalsStore.readErrorStats signatures", () => {
  test("AC-1: same error differing only in line number counts once", async () => {
    const r = await stats([
      hookLine("test", "TypeError: x is undefined at foo.ts:12"),
      hookLine("test", "TypeError: x is undefined at foo.ts:48"),
      hookLine("test", "TypeError: x is undefined at foo.ts:301"),
    ]);
    expect(r).toEqual({ total: 3, unique: 1 });
  });

  test("AC-1: same error differing only in temp path counts once", async () => {
    const r = await stats([
      hookLine("build", "Cannot find module /tmp/abc123/x.ts"),
      hookLine("build", "Cannot find module /tmp/def456/x.ts"),
      hookLine("build", "Cannot find module /var/folders/zz/y.ts"),
    ]);
    expect(r).toEqual({ total: 3, unique: 1 });
  });

  test("AC-1: same error differing only in hex id counts once", async () => {
    const r = await stats([
      hookLine("runtime", "segfault at 0xdeadbeef"),
      hookLine("runtime", "segfault at 0xcafebabe"),
    ]);
    expect(r).toEqual({ total: 2, unique: 1 });
  });

  test("AC-2: two different errors give unique 2", async () => {
    const r = await stats([
      hookLine("test", "TypeError: x is undefined"),
      hookLine("test", "ENOENT: no such file or directory"),
      hookLine("test", "TypeError: x is undefined"),
    ]);
    expect(r).toEqual({ total: 3, unique: 2 });
  });

  test("AC-2: same message with a different type is a different error", async () => {
    const r = await stats([hookLine("lint", "failed"), hookLine("test", "failed")]);
    expect(r).toEqual({ total: 2, unique: 2 });
  });

  test("AC-3: a string signature is used and wins over type/error", async () => {
    const r = await stats([
      JSON.stringify({ signature: "s1", error: "alpha" }),
      JSON.stringify({ signature: "s1", error: "beta" }),
      JSON.stringify({ signature: "s2", error: "alpha" }),
    ]);
    expect(r).toEqual({ total: 3, unique: 2 });
  });

  test("AC-3: signature line and an error-only line are distinct", async () => {
    const r = await stats([
      JSON.stringify({ signature: "s1" }),
      hookLine("test", "boom at a.ts:1"),
    ]);
    expect(r).toEqual({ total: 2, unique: 2 });
  });

  test("AC-4: invalid JSON and field-less objects share one unknown signature", async () => {
    const r = await stats(["not json at all", "{}", JSON.stringify({ command: "x" })]);
    expect(r).toEqual({ total: 3, unique: 1 });
  });

  test("AC-4: unknown lines are distinct from real errors", async () => {
    const r = await stats(["garbage", hookLine("test", "TypeError: boom")]);
    expect(r).toEqual({ total: 2, unique: 2 });
  });

  test("AC-5: missing log gives zeros", async () => {
    env = createTestEnv();
    const store = new FsVitalsStore(runner, env.home, env.root);
    expect(await store.readErrorStats(join(env.root, "nope.jsonl"))).toEqual({
      total: 0,
      unique: 0,
    });
  });

  test("AC-5: empty and blank-only logs give zeros", async () => {
    expect(await stats([], "")).toEqual({ total: 0, unique: 0 });
    expect(await stats([], "\n\n")).toEqual({ total: 0, unique: 0 });
  });
});
