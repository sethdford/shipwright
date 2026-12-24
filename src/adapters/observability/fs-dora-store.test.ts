import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { RunHistoryReader } from "../state/run-history-reader";
import { FsDoraStore } from "./fs-dora-store";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("FsDoraStore", () => {
  test("merges legacy events.jsonl and SQLite durability.db without duplicating events", async () => {
    env = createTestEnv();
    const swDir = join(env.home, ".shipwright");
    mkdirSync(swDir, { recursive: true });
    const now = 1_750_000_000;
    writeFileSync(
      join(swDir, "events.jsonl"),
      `${JSON.stringify({ type: "pipeline.completed", ts_epoch: now - 100, result: "success", duration_s: 600, issue_id: "10" })}\n`,
    );
    const db = new Database(join(env.stateDir, "durability.db"), { create: true });
    db.exec(
      "CREATE TABLE journal_entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, type TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL)",
    );
    const ins = db.query(
      "INSERT INTO journal_entries (run_id, type, at, data) VALUES (?, ?, ?, ?)",
    );
    // Duplicate of events.jsonl row
    ins.run(
      "daemon:events",
      "pipeline.completed",
      new Date((now - 100) * 1000).toISOString(),
      JSON.stringify({ ts_epoch: now - 100, result: "success", duration_s: 600, issue: 10 }),
    );
    // Distinct SQLite-only row
    ins.run(
      "daemon:events",
      "pipeline.completed",
      new Date((now - 50) * 1000).toISOString(),
      JSON.stringify({
        ts_epoch: now - 50,
        result: "success",
        duration_s: 900,
        issue: 11,
        self_heal_cycles: 1,
      }),
    );
    db.close();

    const store = new FsDoraStore(
      new RunHistoryReader(env.home, env.stateDir),
      () => new Date(now * 1000),
    );
    expect(await store.hasEventsSource()).toBe(true);
    const events = await store.readEvents();
    expect(events.length).toBe(2);
    expect(events.map((e) => e.issueId).sort()).toEqual(["10", "11"]);
  });
});
