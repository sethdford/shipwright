import { expect, test } from "bun:test";
import { addCounts, updateCounters } from "./counters";

function storeWith(text: string | null) {
  const files = new Map<string, string>(
    text === null ? [] : [["/h/.shipwright/v9-telemetry.json", text]],
  );
  return {
    home: "/h",
    readText: async (path: string) => files.get(path) ?? null,
    writeText: async (path: string, content: string) => void files.set(path, content),
    saved: () => JSON.parse(files.get("/h/.shipwright/v9-telemetry.json") ?? "null"),
  };
}

test("adds to what is there and keeps the rest", async () => {
  const ws = storeWith('{"runs":2,"digest":"abc","broken":"x"}');
  await addCounts(ws, "v9", { runs: 1, broken: 1, fresh: 3, none: 0 });
  expect(ws.saved()).toEqual({
    runs: 3,
    digest: "abc",
    broken: 1,
    fresh: 3,
    lastUpdatedAt: expect.any(String),
  });
});

test.each([null, "", "not json", "[1]", "null"])("starts from nothing with %p", async (text) => {
  const ws = storeWith(text);
  await addCounts(ws, "v9", { runs: 1 });
  expect(ws.saved()).toEqual({ runs: 1, lastUpdatedAt: expect.any(String) });
});

test("writes nothing when there is nothing to add or no home", async () => {
  const ws = storeWith(null);
  await addCounts(ws, "v9", { runs: 0 });
  await addCounts({ ...ws, home: "" }, "v9", { runs: 1 });
  await addCounts(undefined, "v9", { runs: 1 });
  expect(ws.saved()).toBeNull();
});

test("can keep the highest value, and a disk that fails never fails the command", async () => {
  const ws = storeWith('{"best":5}');
  const best = (n: number) =>
    updateCounters(ws, "v9", (soFar) => ({ best: Math.max(soFar("best"), n) }));
  await best(3);
  expect(ws.saved().best).toBe(5);
  await best(8);
  expect(ws.saved().best).toBe(8);
  const broken = {
    home: "/h",
    readText: () => Promise.reject(new Error("io")),
    writeText: () => Promise.reject(new Error("full")),
  };
  await addCounts(broken, "v9", { runs: 1 });
});
