import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { SqliteDurability } from "../durability/sqlite";
import { RunHistoryReader } from "../state/run-history-reader";
import { FsDaemonObservabilityReader } from "./fs-daemon-obs";

let world: AdapterWorld;
const reader = () =>
  new FsDaemonObservabilityReader(
    world.path("state"),
    world.path("old"),
    world.path("scripts"),
    new RunHistoryReader(world.path("home"), world.path("state")),
  );

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

test("without files there is nothing to read", async () => {
  expect(await reader().readLegacyEvents()).toEqual({ ok: true, value: null });
  expect(await reader().readLegacyState()).toBeNull();
  expect(await reader().readLogTail(5)).toBeNull();
  expect(await reader().readQualityMemory()).toBeNull();
  expect(await reader().readTemplateWeights()).toBeNull();
  expect(await reader().readScriptNames()).toEqual([]);
  expect(await reader().readRecurringFailures()).toEqual([]);
  await reader().followLog(() => {
    throw new Error("there is no log");
  });
});

test("events: only the fields of the right kind count, broken lines are skipped", async () => {
  const full = {
    type: "pipeline.completed",
    ts: "2026-01-01T00:00:00Z",
    ts_epoch: 5,
    result: "success",
    duration_s: 9,
    stage: "build",
    issue: 7,
    cycle: 2,
    passed: true,
  };
  const lines = [JSON.stringify(full), "", "broken", '{"no":"type"}', '{"type":"x","cycle":"2"}'];
  world.file("old/events.jsonl", lines.join("\n"));
  const { ts_epoch: tsEpoch, duration_s: durationS, ...same } = full;
  expect(await reader().readLegacyEvents()).toEqual({
    ok: true,
    value: [{ ...same, tsEpoch, durationS }, { type: "x" }],
  });
  mkdirSync(world.path("state/events.jsonl"), { recursive: true });
  expect((await reader().readLegacyEvents()).ok).toBe(false);
});

test("the old state file: what is missing gets a plain word, not a guess", async () => {
  world.file("state/daemon-state.json", "[broken");
  expect(await reader().readLegacyState()).toBeNull();
  world.file("state/daemon-state.json", "{}");
  expect(await reader().readLegacyState()).toEqual({
    startedAt: "unknown",
    lastPoll: "never",
    activeJobs: [],
    queued: [],
    completed: [],
  });
  world.file(
    "state/daemon-state.json",
    JSON.stringify({
      started_at: "s",
      last_poll: "p",
      active_jobs: [{ issue: "3", title: "t", started_at: "a" }, {}],
      queued: ["4", "x"],
      completed: [{ issue: 1, result: "success", duration: "2m" }, {}],
    }),
  );
  expect(await reader().readLegacyState()).toEqual({
    startedAt: "s",
    lastPoll: "p",
    activeJobs: [
      { issue: 3, title: "t", startedAt: "a" },
      { issue: 0, title: "—", startedAt: "" },
    ],
    queued: [4],
    completed: [
      { issue: 1, result: "success", duration: "2m" },
      { issue: 0, result: "unknown", duration: "—" },
    ],
  });
});

test("the log: the last lines, from the current folder before the old one", async () => {
  world.file("old/daemon.log", "old\n");
  expect(await reader().readLogTail(2)).toEqual(["old"]);
  world.file("state/daemon.log", "1\n2\n3\n");
  expect(await reader().readLogTail(2)).toEqual(["2", "3"]);
});

test("quality: the average of the last ten runs that can be read", async () => {
  world.file("state/quality-scores.jsonl", "broken\n");
  expect(await reader().readQualityMemory()).toBeNull();
  world.file(
    "state/quality-scores.jsonl",
    '{"score":0,"critical":9}\n'.repeat(5) + '{"score":80,"critical":1}\n{"score":90}\n'.repeat(5),
  );
  expect(await reader().readQualityMemory()).toEqual({ avgScore: 85, criticalFindings: 5 });
});

test("template weights, scripts and failures that came back", async () => {
  world.file(
    "state/optimization/template-weights.json",
    '{"weights":{"tdd":{"weight":1.25,"runs":4,"success_rate":0.75},"odd":1,"empty":{}}}',
  );
  expect(await reader().readTemplateWeights()).toEqual({
    tdd: { sampleSize: 4, successRate: 0.75 },
    empty: { sampleSize: 0, successRate: 0 },
  });
  world.file("state/optimization/template-weights.json", "1");
  expect(await reader().readTemplateWeights()).toBeNull();
  for (const name of ["sw-a.sh", "b.sh", "sw-c.ts"]) world.file(`scripts/${name}`, "");
  expect(await reader().readScriptNames()).toEqual(["sw-a.sh"]);
  world.file("old/memory/readme.txt", "");
  world.file("old/memory/r2/failures.json", '{"patterns":"none"}');
  world.file(
    "old/memory/r1/failures.json",
    '{"patterns":[{"pattern":"p","count":3,"stage":"build"},{"pattern":"q","count":1},{"count":2}]}',
  );
  expect(await reader().readRecurringFailures()).toEqual([
    { pattern: "p", stage: "build", seenCount: 3 },
    { pattern: "q", stage: "unknown", seenCount: 1 },
  ]);
});

test("the queued issues are those that no worker holds", async () => {
  mkdirSync(world.path("state"), { recursive: true });
  using db = SqliteDurability.open(world.path("state/durability.db"));
  for (const issue of [4, 7]) {
    const item = { runId: `issue-${issue}`, dedupeKey: `issue-${issue}`, payload: { issue } };
    await db.queue.enqueue({ pool: "daemon:issues", ...item });
  }
  expect(await reader().queuedIssues()).toEqual([4, 7]);
  await db.queue.claim("daemon:issues", "worker", 60_000);
  expect(await reader().queuedIssues()).toEqual([7]);
});
