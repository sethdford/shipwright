import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BunPgClient } from "../adapters/durability/postgres";
import { runBridge } from "../adapters/github/fenced-write-cli";
import { main } from "../main";
import { captureIO } from "./cli-harness";
import { emptyLivePostgres, LIVE_POSTGRES_URL } from "./live-postgres";
import { createTestEnv, type TestEnv } from "./test-env";

/** Two machines on one real Postgres (`.github/workflows/m3-postgres-e2e.yml`). */
const url = LIVE_POSTGRES_URL;

function machine() {
  const world = createTestEnv();
  const env = { HOME: world.home, SHIPWRIGHT_DATABASE_URL: url };
  const run = async (...args: string[]) => {
    const io = captureIO();
    const code = await main(args, io, undefined, undefined, env);
    return { code, out: [...io.outLines, ...io.errLines].join("\n") };
  };
  return { world, env, run };
}

describe.skipIf(!url)("two machines on one shared database", () => {
  let worlds: TestEnv[] = [];
  let a: ReturnType<typeof machine>;
  let b: ReturnType<typeof machine>;

  beforeEach(async () => {
    await emptyLivePostgres();
    [a, b] = [machine(), machine()];
    worlds = [a.world, b.world];
  });
  afterEach(() => {
    for (const world of worlds) world.cleanup();
  });

  test("a daily budget and the money spent count for both", async () => {
    // Before anything is written the tables are not there yet, and that is no error.
    expect((await b.run("activity", "snapshot")).code).toBe(0);
    expect((await a.run("cost", "budget", "set", "1")).code).toBe(0);
    expect((await b.run("cost", "budget", "show")).out).toContain("$1.00");
    expect((await b.run("cost", "check-budget", "0.1")).code).toBe(0);
    expect((await a.run("cost", "record", "100000", "100000", "opus", "build", "7")).code).toBe(0);
    expect((await b.run("cost", "check-budget", "0.1")).code).toBe(2);
    expect((await b.run("activity", "snapshot")).out).toContain("cost.record");
    for (const world of worlds)
      expect(existsSync(join(world.stateDir, "durability.db"))).toBe(false);
  });

  test("a GitHub write of bash is recorded there too", async () => {
    const runner = {
      run: async () => ({ exitCode: 0, stdout: "done", stderr: "", timedOut: false }),
    };
    const argv = ["gh-write", "--key", "once", "--", "issue", "comment", "7", "--body", "hi"];
    const answer = await runBridge(argv, { env: a.env, cwd: a.world.root, runner });
    expect(answer).toMatchObject({ exitCode: 0, stdout: "done" });
    const pg = new BunPgClient(url);
    const rows = await pg.query("SELECT key FROM side_effects WHERE state = 'done'");
    await pg.close();
    expect(rows).toHaveLength(1);
  });
});

test("a mode that does not make sense stops every command but help", async () => {
  const world = createTestEnv();
  const env = { HOME: world.home, SHIPWRIGHT_MODE: "m3" };
  const run = async (...args: string[]) => {
    const io = captureIO();
    return { code: await main(args, io, undefined, undefined, env), err: io.errLines.join("\n") };
  };
  expect(await run("cost", "show")).toEqual({
    code: 2,
    err: "✗ SHIPWRIGHT_MODE=m3 needs SHIPWRIGHT_DATABASE_URL (postgres:// or postgresql://)",
  });
  expect((await run("cost", "--help")).code).toBe(0);
  world.cleanup();
});
