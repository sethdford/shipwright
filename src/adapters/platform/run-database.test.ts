import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDb } from "../../contexts/platform";
import type { Durability } from "../../shared/kernel/durability";
import { captureIO } from "../../testing/cli-harness";
import { emptyLivePostgres, LIVE_POSTGRES_URL } from "../../testing/live-postgres";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { openDurability } from "../durability/open-durability";
import { buildRunDatabase } from "./build-run-database";
import { placeOf } from "./postgres-run-database";

const DAYS_AGO = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
let home: TestEnv;
let file: string;
beforeEach(() => {
  home = createTestEnv();
  file = join(home.home, ".shipwright", "durability.db");
});
afterEach(() => home.cleanup());

async function db(env: Record<string, string>, ...args: string[]) {
  const io = captureIO();
  const code = await runDb(args, () => buildRunDatabase({ HOME: home.home, ...env }), io);
  return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}
const local = (...args: string[]) => db({}, ...args);

const must = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};

/** A run of an issue that ended, or one whose worker is gone or still at work. */
async function play(
  store: Durability,
  issue: number,
  days: number,
  end: "success" | "failure" | "gone" | "live",
) {
  const runId = `run-${issue}`;
  const item = { runId, pool: "pipeline", dedupeKey: runId, payload: { issue } };
  must(await store.queue.enqueue(item));
  const lease = must(await store.queue.claim("pipeline", "w", end === "gone" ? 150 : 60_000));
  if (!lease) throw new Error("no lease");
  const write = async (type: string, data = {}) =>
    must(await store.journal.append(lease.fence, { type, at: DAYS_AGO(days), data }));
  if (end === "gone") {
    await write("pipeline.started", { issue });
    await Bun.sleep(170);
    return;
  }
  await write("pipeline.started", { issue });
  await write("pipeline.facts", { big: "x".repeat(2000) });
  if (end === "live") return;
  must(await store.signals.send({ runId, name: "go", payload: {} }));
  must(await store.signals.take(runId, "go"));
  await write("pipeline.completed", { result: end, issue });
  must(await store.queue.complete(lease.fence, end === "success" ? "succeeded" : "failed"));
}

type Played = readonly [issue: number, days: number, end: "success" | "failure" | "gone" | "live"];

async function played(env: Record<string, string>, ...runs: readonly Played[]) {
  const store = openDurability({ HOME: home.home, ...env });
  try {
    for (const [issue, days, end] of runs) await play(store, issue, days, end);
  } finally {
    await store.close();
  }
}

describe("the run database of one machine", () => {
  test("before the first run there is none, and init makes it", async () => {
    expect((await local("status")).out).toContain("No run database yet");
    expect(await local("health")).toMatchObject({ code: 0 });
    expect(await local("export", join(home.root, "x.db"))).toMatchObject({ code: 1 });
    expect((await local("cleanup")).out).toContain("Nothing to delete");
    expect((await local("init")).out).toContain(`Run database ready: ${file}`);
    expect((await local("health")).out).toBe(`Healthy: ${file}`);
  });

  test("a layout of another version is found", async () => {
    await local("init");
    const version = (n: number) => new Database(file).run(`PRAGMA user_version = ${n}`);
    version(0);
    expect((await local("health")).err).toContain("shipwright db migrate");
    version(99);
    expect((await local("status")).out).toContain("a newer Shipwright made it");
  });

  test("status counts the runs, and a run whose worker is gone is a finding", async () => {
    await played({}, [1, 3, "success"], [2, 2, "failure"], [3, 1, "gone"]);
    const { code, out } = await local("status");
    expect(code).toBe(0);
    expect(out).toContain("Runs:    3 (1 shipped, 1 failed, 0 replaced, 1 open");
    expect(out).toContain("the run of issue 3 stopped without an end: silent for 24 h");
    expect(await local("health")).toMatchObject({ code: 1, out: "" });
    expect((await local("query", "failure")).out).toContain("#2");
    expect((await local("query", "waiting")).out).toBe("No matching runs.");
    expect(await local("query", "odd")).toMatchObject({ code: 2 });
  });

  test("cleanup shows first, then takes only what a resume of an old run needs", async () => {
    await played({}, [1, 90, "success"], [2, 2, "success"], [3, 90, "live"]);
    const shown = (await local("cleanup")).out;
    expect(shown).toContain("Would delete 1 saved step(s) and 1 used signal(s) of 1 run(s)");
    expect((await local("cleanup")).out).toBe(shown);
    expect((await local("cleanup", "30", "--yes")).out).toContain("Deleted 1 saved step(s)");
    expect((await local("cleanup")).out).toContain("Nothing to delete");
    expect((await local("query", "success")).out.split("\n")).toHaveLength(2);
    for (const days of ["0", "x"]) expect((await local("cleanup", days)).code).toBe(2);
  });

  test("export and import carry every row, and keep what was there", async () => {
    await played({}, [1, 3, "success"]);
    const copy = join(home.root, "it's a copy.db");
    expect(await local("export", copy)).toMatchObject({ code: 0 });
    expect((await local("export", copy)).err).toContain("already there");
    await played({}, [2, 1, "success"]);
    expect(await local("import", copy)).toMatchObject({ code: 0 });
    expect((await local("query")).out).not.toContain("#2");
    const kept = readdirSync(join(home.home, ".shipwright")).find((f) =>
      f.includes("before-import"),
    );
    expect(await local("import", join(home.home, ".shipwright", kept ?? ""))).toMatchObject({
      code: 0,
    });
    expect((await local("query")).out).toContain("#2");
  });

  test("import refuses a file that is no copy, and a database that a run works on", async () => {
    await played({}, [1, 1, "live"]);
    const text = join(home.root, "x.txt");
    writeFileSync(text, "hello");
    expect((await local("import", text)).err).toContain("is not a copy of a run database");
    const other = join(home.root, "other.db");
    new Database(other, { create: true }).run("CREATE TABLE a (b)");
    expect((await local("import", other)).err).toContain("no table work_items");
    expect((await local("import", join(home.root, "none.db"))).err).toContain("there is no file");
    expect(await local("import")).toMatchObject({ code: 2 });
    const copy = join(home.root, "copy.db");
    await local("export", copy);
    expect((await local("import", copy)).err).toContain("1 run(s) are working on it now (run-1)");
    expect((await local("query")).out).toContain("#1");
  });

  test("a damaged database is found, and a copy can take its place", async () => {
    await played({}, [1, 1, "success"]);
    const copy = join(home.root, "copy.db");
    await local("export", copy);
    for (const end of ["", "-wal", "-shm"]) {
      if (existsSync(file + end)) writeFileSync(file + end, "x".repeat(8192));
    }
    expect(await local("status")).toMatchObject({ code: 1 });
    expect((await local("health")).err).toContain("it can't be read");
    expect((await local("import", copy)).out).toContain("before-import");
    expect((await local("health")).code).toBe(0);
  });
});

test("the address of a shared database is shown without its password", () => {
  expect(placeOf("postgres://me:secret@db.host:5432/runs?ssl=1")).toBe(
    "postgres://db.host:5432/runs",
  );
});

test("a shared database that can't be reached is a finding, not a crash", async () => {
  const env = { SHIPWRIGHT_DATABASE_URL: "postgres://me:secret@127.0.0.1:1/none" };
  const { code, out } = await db(env, "status");
  expect(code).toBe(1);
  expect(out).toContain("it can't be read");
  expect(out).not.toContain("secret");
});

describe.skipIf(!LIVE_POSTGRES_URL)("the run database that machines share", () => {
  test("has the same status, query and cleanup, and leaves copies to Postgres", async () => {
    await emptyLivePostgres();
    const env = { SHIPWRIGHT_DATABASE_URL: LIVE_POSTGRES_URL };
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
  });
});
