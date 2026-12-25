import { describe, expect, test } from "bun:test";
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

describe("with several repositories", () => {
  const at = (minute: number) => `2026-12-24T11:${String(minute).padStart(2, "0")}:00Z`;
  const started = event("daemon.started", at(0));
  const run = (repo: string, minute: number) => [
    event("pipeline.started", at(minute), { run_id: `run-${repo}`, issue: "7", repo }),
    event("stage.completed", at(minute + 1), { run_id: `run-${repo}`, issue: "7", stage: "plan" }),
    event("cost.record", at(minute + 1), { run_id: `run-${repo}`, issue: 7, cost_usd: minute }),
  ];

  test("each issue has the name of its repository, wherever it is named", async () => {
    const job = (repo: string) => ({ issue: 7, repo, title: repo, started_at: at(1) });
    const state = {
      ...STATE,
      active_jobs: [job("acme/api"), job("acme/web")],
      queued: ["acme/web#8"],
      recent_completions: [{ issue: 3, repo: "acme/web", result: "success" }],
      titles: { "acme/web#8": "Fix logout" },
    };
    const waits = event("stage.gate_waiting", at(9), { run_id: "run-acme/web", stage: "merge" });
    const events = [started, ...run("acme/api", 2), ...run("acme/web", 4), { ...waits, issue: 7 }];
    const { daemon, costs, waiting, events: named } = await feedOf(events, state);
    expect(daemon?.active_jobs.map((j) => [j.issue, j.stage])).toEqual([
      ["acme/api#7", "plan"],
      ["acme/web#7", "intake"],
    ]);
    expect(daemon?.queued).toEqual([{ issue: "acme/web#8", title: "Fix logout" }]);
    expect(daemon?.recent_completions[0]?.issue).toBe("acme/web#3");
    expect(costs.by_issue).toEqual({ "acme/api#7": 2, "acme/web#7": 4 });
    expect(waiting.map(({ issue }) => issue)).toEqual(["acme/web#7"]);
    expect(named.filter((e) => e.type === "stage.completed").map((e) => e.issue)).toEqual([
      "acme/api#7",
      "acme/web#7",
    ]);
  });

  test("the job of a daemon that names no repository gets the one of its run", async () => {
    const events = [
      started,
      ...run("acme/api", 2),
      event("daemon.reap", at(5), { issue: 7, result: "success" }),
      event("daemon.spawn", at(6), { issue: 7 }),
      ...run("acme/web", 7),
    ];
    const state = { ...STATE, active_jobs: [{ issue: 7, started_at: at(6) }] };
    const { daemon, events: named } = await feedOf(events, state);
    expect(daemon?.active_jobs[0]?.issue).toBe("acme/web#7");
    const ofDaemon = named.filter((e) => /^daemon\.(?:reap|spawn)$/.test(e.type));
    expect(ofDaemon.map((e) => e.issue)).toEqual(["acme/api#7", "acme/web#7"]);
  });

  test("the number is enough while only one is at work", async () => {
    const { events, daemon } = await feedOf([started, ...run("acme/api", 2)], {
      ...STATE,
      active_jobs: [{ issue: 7, repo: "acme/api", started_at: at(1) }],
      queued: ["acme/api#8"],
    });
    expect(events.at(-1)?.issue).toBe(7);
    expect(daemon?.active_jobs[0]).toMatchObject({ issue: 7, stage: "plan" });
    expect(daemon?.queued[0]?.issue).toBe(8);
  });
});
