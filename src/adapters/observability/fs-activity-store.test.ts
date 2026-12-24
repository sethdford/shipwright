import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { RunHistoryReader } from "../state/run-history-reader";
import { FsActivityStore } from "./fs-activity-store";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("FsActivityStore", () => {
  test("merges legacy events.jsonl and SQLite durability.db in chronological order without duplicates", async () => {
    env = createTestEnv();
    const swDir = join(env.home, ".shipwright");
    mkdirSync(swDir, { recursive: true });
    writeFileSync(
      join(swDir, "events.jsonl"),
      `${JSON.stringify({ ts: "2026-01-15T10:00:00Z", ts_epoch: 1000, type: "commit", agent: "builder1", message: "init" })}\n`,
    );
    const db = new Database(join(env.stateDir, "durability.db"), { create: true });
    db.exec(
      "CREATE TABLE journal_entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, type TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL)",
    );
    const ins = db.query(
      "INSERT INTO journal_entries (run_id, type, at, data) VALUES (?, ?, ?, ?)",
    );
    ins.run(
      "daemon:events",
      "commit",
      "2026-01-15T10:00:00Z",
      JSON.stringify({ ts_epoch: 1000, agent: "builder1", message: "init" }),
    );
    ins.run(
      "daemon:events",
      "test.passed",
      "2026-01-15T10:05:00Z",
      JSON.stringify({ ts_epoch: 1300, agent: "tester1", count: 12 }),
    );
    db.close();

    const store = new FsActivityStore(new RunHistoryReader(env.home, env.stateDir));
    expect(await store.hasEventsSource()).toBe(true);
    const events = await store.readEvents();
    expect(events.map((e) => `${e.agent}:${e.type}`)).toEqual([
      "builder1:commit",
      "tester1:test.passed",
    ]);
  });
});
