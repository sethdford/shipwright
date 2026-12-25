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
    new RunHistoryReader(world.path("home"), world.path("state"), world.path("old/events.jsonl")),
    async () => "acme/calc",
  );

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

test("without files there is nothing to read", async () => {
  expect(await reader().events()).toEqual({ ok: true, value: [] });
  expect(await reader().readLegacyState()).toBeNull();
  expect(await reader().readLogTail(5)).toBeNull();
  expect(await reader().readQualityMemory()).toBeNull();
  expect(await reader().readTemplateWeights()).toBeNull();
  expect(await reader().readScriptNames()).toEqual([]);
  expect(await reader().readRecurringFailures()).toEqual([]);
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
  expect(await reader().events()).toEqual({
    ok: true,
    value: [
      { type: "x", ts: "", tsEpoch: 0 },
      { ...same, tsEpoch, durationS },
    ],
  });
});

test("a history that cannot be read is an error for the metrics, and teaches nothing", async () => {
  mkdirSync(world.path("old/events.jsonl"), { recursive: true });
  expect((await reader().events()).ok).toBe(false);
  expect(await reader().readTemplateWeights()).toBeNull();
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

const T0 = Date.now() - 86_400_000;
const at = (minute: number) => new Date(T0 + minute * 60_000).toISOString();
interface Run {
  readonly issue: number;
  readonly result: "success" | "failure";
  readonly template?: string;
  readonly repo?: string;
  readonly heals?: number;
  readonly redteamFailed?: boolean;
  readonly symptom?: string;
}

/** The lines that one run leaves in the history, in the older log's shape. */
function linesOf(run: Run, i: number): object[] {
  const { issue, result, template = "standard", repo = "acme/calc", heals = 0 } = run;
  const about = { run_id: `p${i}`, issue, repo, ts: at(i), ts_epoch: (T0 + i * 60_000) / 1000 };
  const symptom = run.symptom ?? "";
  return [
    { ...about, type: "pipeline.started", pipeline: template },
    ...Array.from({ length: heals }, () => ({ ...about, type: "pipeline.self_heal" })),
    ...(symptom
      ? [
          {
            ...{ type: "learning.run-lesson", ts: at(i), at: at(i), kind: "failure", repo },
            ...{ runId: `p${i}`, signature: symptom, symptom, stage: "test" },
          },
        ]
      : []),
    { ...about, type: "stage.completed", stage: "build", duration_s: 100 + i },
    {
      ...about,
      type: "pipeline.merge_verdict",
      facts: { redteamFailed: run.redteamFailed ?? false },
    },
    { ...about, type: "pipeline.completed", result },
  ];
}
const history = (...runs: Run[]) =>
  world.file(
    "old/events.jsonl",
    runs.flatMap((run, i) => linesOf(run, i).map((line) => `${JSON.stringify(line)}\n`)).join(""),
  );
const times = (n: number, run: Omit<Run, "issue">): Run[] =>
  Array.from({ length: n }, (_, i) => ({ issue: i + 1, ...run }));

test("quality: what the last ten runs of this repository say", async () => {
  history(...times(4, { result: "failure" }));
  expect(await reader().readQualityMemory()).toBeNull();
  history(
    ...times(5, { result: "failure" }),
    ...times(8, { result: "success" }),
    { issue: 20, result: "success", heals: 2, redteamFailed: true },
    { issue: 21, result: "failure" },
    ...times(9, { result: "failure", repo: "acme/other" }),
  );
  expect(await reader().readQualityMemory()).toEqual({ avgScore: 85, criticalFindings: 1 });
});

test("template weights: how often each template shipped in this repository", async () => {
  history(
    ...times(3, { result: "success", template: "tdd" }),
    { issue: 9, result: "failure", template: "tdd" },
    { issue: 9, result: "failure", template: "tdd", repo: "acme/other" },
  );
  expect(await reader().readTemplateWeights()).toEqual({
    tdd: { sampleSize: 4, successRate: 0.75 },
  });
});

test("recurring failures: several issues met them; tries on one issue count once", async () => {
  const symptom = "adds | expected 3, received 4";
  history(
    { issue: 1, result: "failure", symptom },
    { issue: 1, result: "success", symptom },
    { issue: 2, result: "success", symptom },
    { issue: 3, result: "failure", symptom: "only once" },
    { issue: 4, result: "failure", symptom, repo: "acme/other" },
  );
  expect(await reader().readRecurringFailures()).toEqual([
    { pattern: symptom, stage: "test", seenCount: 2, seenAt: expect.any(Array) },
  ]);
});

test("the scripts of the project", async () => {
  for (const name of ["sw-a.sh", "b.sh", "sw-c.ts"]) world.file(`scripts/${name}`, "");
  expect(await reader().readScriptNames()).toEqual(["sw-a.sh"]);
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
