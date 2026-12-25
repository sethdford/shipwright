import { expect, test } from "bun:test";
import { emptyRepoMemory } from "./memory";
import { type MemoryEntry, memoryEntries, searchMemory } from "./memory-search";

const DAY = 86_400;
const NOW = 1_000 * DAY;
const entry = (text: string, daysAgo = 10): MemoryEntry => ({
  ...{ source: "failures", text },
  at: NOW - daysAgo * DAY,
});
const texts = (entries: readonly MemoryEntry[], query: string) =>
  searchMemory(entries, query, NOW).map((h) => h.text);

test("the entry that matches more of the question comes first", () => {
  const both = entry("the token cache expired");
  expect(
    texts([entry("cache is full"), both, entry("disk is full")], "expired token cache"),
  ).toEqual([both.text, "cache is full"]);
});

test("an error code is found although it is no word", () => {
  expect(texts([entry("TS2322: not assignable"), entry("TS2345: argument")], "ts2322")).toEqual([
    "TS2322: not assignable",
  ]);
});

test("of two equal matches the newer comes first, and nothing is found for no question", () => {
  const entries = [entry("port in use, old", 200), entry("port in use, new", 1)];
  expect(texts(entries, "port")).toEqual(["port in use, new", "port in use, old"]);
  expect(texts(entries, "  ")).toEqual([]);
});

test("lessons of runs and the project's own facts are part of the memory", () => {
  const snap = emptyRepoMemory("abc", "acme/calc");
  const lesson = {
    signature: "s",
    stage: "build",
    symptom: "ENOENT db.json",
    fix: "create it first",
  };
  const lastSeenAt = "2026-12-01T00:00:00Z";
  const runLessons = [{ ...lesson, files: [], repairs: 1, recurred: 0, lastSeenAt }];
  const entries = memoryEntries({ snap, factoryLessons: [], runLessons });
  expect(entries.at(-1)?.text).toBe("build: ENOENT db.json (fix: create it first)");
  expect(entries.at(-1)?.at).toBe(Date.parse(lastSeenAt) / 1000);
});
