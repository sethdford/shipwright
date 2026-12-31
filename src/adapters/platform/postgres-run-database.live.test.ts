import { expect, test } from "bun:test";
import { runDb } from "../../contexts/platform";
import { captureIO } from "../../testing/cli-harness";
import { emptyLivePostgres, LIVE_POSTGRES_URL } from "../../testing/live-postgres";
import { played } from "../../testing/played-runs";
import { createTestEnv } from "../../testing/test-env";
import { buildRunDatabase } from "./build-run-database";

async function db(env: Record<string, string>, ...args: string[]) {
  const io = captureIO();
  const code = await runDb(args, () => buildRunDatabase(env), io);
  return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}

test.skipIf(!LIVE_POSTGRES_URL)(
  "has the same status, query and cleanup, and leaves copies to Postgres",
  async () => {
    await emptyLivePostgres();
    const home = createTestEnv();
    const env = { HOME: home.home, SHIPWRIGHT_DATABASE_URL: LIVE_POSTGRES_URL };
    expect((await db(env, "status")).out).toContain("No run database yet");
    expect((await db(env, "init")).out).toContain("Run database ready: postgres://");
    await played(env, [1, 90, "success"], [2, 1, "gone"]);
    expect((await db(env, "status")).out).toContain("the run of issue 2 stopped without an end");
    expect((await db(env, "cleanup")).out).toContain("Would delete 1 saved step(s) and 1 used");
    expect((await db(env, "cleanup", "30", "--yes")).out).toContain("Deleted 1 saved step(s)");
    expect((await db(env, "cleanup")).out).toContain("Nothing to delete");
    for (const sub of [["export"], ["import", "x"]]) {
      expect((await db(env, ...sub)).err).toContain("pg_dump");
    }
    await emptyLivePostgres();
    home.cleanup();
  },
);
