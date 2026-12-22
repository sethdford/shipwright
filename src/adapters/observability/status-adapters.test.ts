import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { RunHistoryReader } from "../state/run-history-reader";
import { FsOtelStore } from "./fs-otel-store";
import { FsStatusReader } from "./fs-status-reader";

let world: AdapterWorld;

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

describe("what `status` reads", () => {
  const reader = () => new FsStatusReader(world.runner, world.env.home);
  const state = (name: string, value: unknown) =>
    world.file(
      `home/.shipwright/${name}`,
      typeof value === "string" ? value : JSON.stringify(value),
    );

  test("tmux windows, and none when tmux does not answer", async () => {
    world.state.answer = () => ({ stdout: "main:0|Claude lead|3|1\nmain:1|vim|x|0\n" });
    expect(await reader().listTmuxWindows()).toEqual([
      { session_window: "main:0", name: "Claude lead", panes: 3, active: true, claude: true },
      { session_window: "main:1", name: "vim", panes: 0, active: false, claude: false },
    ]);
    world.state.answer = () => ({ exitCode: 1 });
    expect(await reader().listTmuxWindows()).toEqual([]);
    world.state.answer = () => {
      throw new Error("no tmux");
    };
    expect(await reader().listTmuxWindows()).toEqual([]);
  });

  test("teams with their members, and tasks by what they are doing", async () => {
    expect(await reader().listTeams()).toEqual([]);
    expect(await reader().listTaskLists()).toEqual([]);
    world.file("home/.claude/teams/b/config.json", '{"members":[{"name":"ada"},{}]}');
    world.file("home/.claude/teams/a/other.txt", "");
    expect(await reader().listTeams()).toEqual([
      { name: "a", members: 0, has_config: false },
      { name: "b", members: 2, has_config: true, memberNames: ["ada"] },
    ]);
    const tasks = ["completed", "in_progress", "pending", "strange"];
    for (const [i, status] of tasks.entries()) {
      world.file(`home/.claude/tasks/b/${i}.json`, JSON.stringify({ status }));
    }
    world.file("home/.claude/tasks/b/note.txt", "");
    expect(await reader().listTaskLists()).toEqual([
      { team: "b", total: 4, completed: 1, in_progress: 1, pending: 1 },
    ]);
  });

  test("the state file of an old daemon, while there is no run history", async () => {
    expect(await reader().readDaemonState()).toBeNull();
    state("daemon-state.json", {
      started_at: "s",
      active_jobs: [{ issue: 1 }, "broken"],
      queued: [2, "x"],
      completed: [{ issue: 3 }, { issue: 4 }],
      titles: { 1: "one", 2: 5 },
    });
    state("daemon.pid", "42\n");
    expect(await reader().readDaemonState()).toMatchObject({
      running: true,
      pid: 42,
      started_at: "s",
      last_poll: null,
      active_jobs: [{ issue: 1 }],
      queued: [2],
      recent_completions: [{ issue: 4 }, { issue: 3 }],
      titles: { 1: "one" },
    });
    world.state.answer = () => ({ exitCode: 1 });
    expect(await reader().readDaemonState()).toMatchObject({ running: false, pid: null });
  });

  test("heartbeats: alive only when the program still runs", async () => {
    expect(await reader().listHeartbeats()).toEqual([]);
    state("heartbeats/a.json", { pid: 42, stage: "build", iteration: 2, issue: "7", memory_mb: 9 });
    state("heartbeats/b.json", "broken");
    expect(await reader().listHeartbeats()).toMatchObject([
      { job_id: "a", stage: "build", iteration: 2, pid: 42, alive: true, issue: "7", memory_mb: 9 },
      { job_id: "b", stage: "unknown", iteration: 0, pid: null, alive: false, issue: null },
    ]);
    world.state.answer = () => ({ exitCode: 1 });
    expect((await reader().listHeartbeats())[0]?.alive).toBe(false);
  });

  test("the tracker, the machines and the state of one checkout", async () => {
    expect(await reader().readTrackerConfig()).toBeNull();
    state("tracker-config.json", { provider: "none" });
    expect(await reader().readTrackerConfig()).toBeNull();
    state("tracker-config.json", { provider: "linear" });
    expect(await reader().readTrackerConfig()).toEqual({ provider: "linear", url: null });
    state("tracker-config.json", { provider: "jira", jira: { base_url: "https://j" } });
    expect(await reader().readTrackerConfig()).toEqual({ provider: "jira", url: "https://j" });
    expect(await reader().listRemoteMachines()).toEqual([]);
    state("machines.json", { machines: [{ name: "m" }, 1] });
    expect(await reader().listRemoteMachines()).toEqual([{ name: "m" }]);
    expect(await reader().readWorktreePipelineState(world.path("w"))).toBeNull();
    world.file("w/.claude/pipeline-state.md", "---\nstatus: running\nissue: 7\n---\n");
    expect(await reader().readWorktreePipelineState(world.path("w"))).not.toBeNull();
  });

  test("the team dashboard: who is online, or that it could not be reached", async () => {
    const dashboardUrl = "http://localhost:8767";
    expect(await reader().readConnectedDevelopers("json")).toMatchObject({ status: null });
    expect(world.ran).toEqual([]);
    const answer = { total_online: 1, developers: [{ developer_id: "ada" }, 3] };
    world.state.answer = () => ({ stdout: JSON.stringify(answer) });
    expect(await reader().readConnectedDevelopers("human")).toEqual({
      status: { reachable: true, total_online: 1, developers: [{ developer_id: "ada" }] },
      dashboardUrl,
      curlAvailable: true,
    });
    const offline = { reachable: false, total_online: 0, developers: [] };
    for (const stdout of ["", "<html>"]) {
      world.state.answer = () => ({ stdout });
      expect((await reader().readConnectedDevelopers("human")).status).toEqual(offline);
    }
    state("team-config.json", { dashboard_url: "http://team" });
    await reader().readConnectedDevelopers("json");
    expect(world.typed().at(-1)).toEndWith("http://team/api/status");
    world.state.answer = () => {
      throw new Error("curl: not found");
    };
    expect(await reader().readConnectedDevelopers("human")).toMatchObject({
      status: null,
      curlAvailable: false,
    });
  });

  test("the database: its counts, and nothing when it cannot be read", async () => {
    expect(await reader().readDatabaseStatus()).toBeNull();
    state("shipwright.db", "12345");
    world.state.answer = ({ argv }) => ({
      stdout: argv.at(-1)?.includes("PRAGMA")
        ? "wal\n"
        : argv.at(-1)?.includes("events")
          ? "7"
          : "x",
    });
    expect(await reader().readDatabaseStatus()).toEqual({
      schema_version: 0,
      wal_mode: "wal",
      events: 7,
      runs: 0,
      costs: 0,
      size_bytes: 5,
    });
    world.state.answer = () => ({ exitCode: 1 });
    expect(await reader().readDatabaseStatus()).toBeNull();
  });
});

test("otel: reads the run history and says whether the numbers arrived", async () => {
  world.file("home/.shipwright/events.jsonl", '{"type":"pipeline.started"}\n');
  const history = new RunHistoryReader(world.env.home);
  const store = new FsOtelStore(world.runner, history, { TOKEN: "t", UNSET: undefined });
  expect((await store.readEvents()).map((e) => e.type)).toEqual(["pipeline.started"]);
  expect(await store.readQueueDepth()).toBe(0);
  const send = () => store.postJson("http://otel/v1", '{"a":"b c"}');
  expect(await send()).toEqual({ ok: true, message: "ok" });
  expect(world.ran[0]).toMatchObject({ env: { TOKEN: "t" } });
  expect(world.ran[0]?.argv.slice(-2)).toEqual(['{"a":"b c"}', "http://otel/v1"]);
  world.state.answer = () => ({ exitCode: 22 });
  expect(await send()).toEqual({ ok: false, message: "curl exited 22" });
  world.state.answer = () => {
    throw new Error("no curl");
  };
  expect((await send()).ok).toBe(false);
  await new FsOtelStore(world.runner, history).postJson("u", "{}").catch(() => {});
  expect(world.ran.at(-1)?.env).toBeUndefined();
});
