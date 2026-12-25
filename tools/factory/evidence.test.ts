import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJournal, readQueue, stageCosts } from "./evidence";

test("a daemon that has not made its tables yet has done nothing so far", () => {
  const state = mkdtempSync(join(tmpdir(), "evidence-"));
  const db = new Database(join(state, "durability.db"));
  try {
    db.run("CREATE TABLE schema_version (version INTEGER)");
    expect(readJournal(state)).toEqual([]);
    expect(readQueue(state)).toEqual([]);
  } finally {
    db.close();
    rmSync(state, { recursive: true });
  }
});

test("stageCosts lists each stage that cost something, failed ones too", () => {
  const entry = (type: string, stage: string, costUsd: number) => ({
    stream: "run-1",
    type,
    at: 0,
    data: { stage, costUsd },
  });
  const journal = [
    entry("stage.completed", "intake", 0),
    entry("stage.completed", "build", 1.234),
    entry("stage.failed", "compound_quality", 0.5),
    entry("pipeline.cost", "all", 9),
  ];
  expect(stageCosts(journal)).toEqual([
    "run-1 build: $1.23",
    "run-1 compound_quality: $0.50, failed",
  ]);
});
