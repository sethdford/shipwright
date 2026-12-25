import { expect, test } from "bun:test";
import type { RunEvent } from "../../../shared/kernel/run-history";
import type { DaemonStateSnapshot } from "../domain/status-types";
import { dashboardFeed } from "./dashboard-feed";

const NOW = new Date("2026-12-24T12:00:00Z");
const event = (type: string, at: string, more: object = {}): RunEvent => ({
  type,
  ts: at,
  ts_epoch: Date.parse(at) / 1000,
  ...more,
});
const STATE: DaemonStateSnapshot = {
  running: true,
  pid: 9,
  started_at: "2026-12-24T10:00:00Z",
  last_poll: null,
  active_jobs: [{ issue: 7, title: "Add login", started_at: "2026-12-24T11:00:00Z" }],
  queued: [8],
  recent_completions: [],
  titles: { 7: "Add login", 8: "Fix logout" },
};
const feedOf = (events: readonly RunEvent[], daemon: DaemonStateSnapshot | null = STATE) =>
  dashboardFeed({ runEvents: async () => events, readDaemonState: async () => daemon }, NOW);

test("says what the daemon does, with the stage of each run and the title of each waiting issue", async () => {
  const run = { run_id: "pipeline-1", issue: "7" };
  const { daemon } = await feedOf([
    event("daemon.started", "2026-12-24T10:00:00Z", { max_parallel: 4 }),
    event("pipeline.started", "2026-12-24T11:00:00Z", run),
    event("stage.completed", "2026-12-24T11:05:00Z", { ...run, stage: "plan" }),
  ]);
  expect(daemon).toMatchObject({
    pid: 9,
    max_parallel: 4,
    active_jobs: [{ issue: 7, stage: "plan", started_epoch: 1_798_110_000 }],
    queued: [{ issue: 8, title: "Fix logout" }],
  });
});

test("leaves the daemon out when only an older version ran here", async () => {
  expect((await feedOf([event("stage.completed", "2026-12-24T11:00:00Z")])).daemon).toBeNull();
});

test("counts the cost of every event, and of today from midnight UTC", async () => {
  const feed = await feedOf([
    event("cost.record", "2026-12-23T23:59:59Z", { issue: 7, cost_usd: 1 }),
    event("cost.record", "2026-12-24T00:00:00Z", { issue: 7, cost_usd: 2 }),
    event("pipeline.completed", "2026-12-24T01:00:00Z", { issue: 7, cost_usd: 3 }),
  ]);
  expect(feed.costs).toEqual({ total_usd: 3, today_usd: 2, by_issue: { 7: 3 } });
});

test("the newest budget counts, and one that is switched off is no budget", async () => {
  const on = event("cost.budget_set", "2026-12-24T01:00:00Z", {
    enabled: true,
    daily_budget_usd: 40,
  });
  expect((await feedOf([on])).daily_budget_usd).toBe(40);
  const off = event("cost.budget_set", "2026-12-24T02:00:00Z", { enabled: false });
  expect((await feedOf([on, off])).daily_budget_usd).toBeNull();
});

test("keeps the last usage-limit pause and leaves the polls out", async () => {
  const feed = await feedOf([
    event("daemon.usage_limit_paused", "2026-12-24T01:00:00Z"),
    event("daemon.usage_limit_retriaged", "2026-12-24T01:00:01Z"),
    event("daemon.poll", "2026-12-24T01:00:02Z"),
  ]);
  expect(feed.usage_limit?.type).toBe("daemon.usage_limit_paused");
  expect(feed.events.map((e) => e.type)).not.toContain("daemon.poll");
});

test("lists the runs that wait for a person, until they go on", async () => {
  const run = { run_id: "pipeline-1", issue: "7" };
  const waits = [
    event("pipeline.started", "2026-12-24T11:00:00Z", run),
    event("stage.gate_waiting", "2026-12-24T11:05:00Z", { ...run, stage: "merge" }),
  ];
  expect((await feedOf(waits)).waiting).toEqual([
    { issue: 7, title: "Add login", stage: "merge", requested_at: "2026-12-24T11:05:00Z" },
  ]);
  const goesOn = event("pipeline.started", "2026-12-24T11:10:00Z", run);
  expect((await feedOf([...waits, goesOn])).waiting).toEqual([]);
});
