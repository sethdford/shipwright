import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDb } from "../../contexts/platform";
import { captureIO } from "../../testing/cli-harness";
import { played } from "../../testing/played-runs";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { buildRunDatabase } from "./build-run-database";
import { placeOf } from "./postgres-run-database";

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
    await played({ HOME: home.home }, [1, 3, "success"], [2, 2, "failure"], [3, 1, "gone"]);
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
    await played({ HOME: home.home }, [1, 90, "success"], [2, 2, "success"], [3, 90, "live"]);
    const shown = (await local("cleanup")).out;
    expect(shown).toContain("Would delete 1 saved step(s) and 1 used signal(s) of 1 run(s)");
    expect((await local("cleanup")).out).toBe(shown);
    expect((await local("cleanup", "30", "--yes")).out).toContain("Deleted 1 saved step(s)");
    expect((await local("cleanup")).out).toContain("Nothing to delete");
    expect((await local("query", "success")).out.split("\n")).toHaveLength(2);
    for (const days of ["0", "x"]) expect((await local("cleanup", days)).code).toBe(2);
  });

  test("export and import carry every row, and keep what was there", async () => {
    await played({ HOME: home.home }, [1, 3, "success"]);
    const copy = join(home.root, "it's a copy.db");
    expect(await local("export", copy)).toMatchObject({ code: 0 });
    expect((await local("export", copy)).err).toContain("already there");
    await played({ HOME: home.home }, [2, 1, "success"]);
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
    await played({ HOME: home.home }, [1, 1, "live"]);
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
    await played({ HOME: home.home }, [1, 1, "success"]);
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
