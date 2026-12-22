import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { TmuxReaperPort } from "./tmux-reaper-port";

let world: AdapterWorld;
const port = () => new TmuxReaperPort(world.runner, world.durability, { HOME: world.env.home });

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

test("lists panes and windows, and none when tmux does not answer", async () => {
  world.state.answer = ({ argv }) => ({
    stdout: argv.includes("list-panes")
      ? "claude-a|lead|42|bash|1|7|0|%3\n"
      : "main:1 claude-a 2\n",
  });
  expect(await port().listPanes()).toHaveLength(1);
  expect((await port().listPanes())[0]).toMatchObject({ paneId: "%3" });
  expect(await port().listWindows()).toHaveLength(1);
  world.state.answer = () => ({ exitCode: 1, stdout: "claude-a|lead|42|bash|1|7|0|%3\n" });
  expect(await port().listPanes()).toEqual([]);
  expect(await port().listWindows()).toEqual([]);
});

test("says whether tmux really closed the pane or window", async () => {
  expect(await port().killPane("%3")).toBe(true);
  expect(await port().killWindow("main:1")).toBe(true);
  expect(world.typed()).toEqual(["tmux kill-pane -t %3", "tmux kill-window -t main:1"]);
  world.state.answer = () => ({ exitCode: 1 });
  expect(await port().killPane("%3")).toBe(false);
  expect(await port().killWindow("main:1")).toBe(false);
});

test("finds and removes the folders of one team only", () => {
  expect(port().listTeamDirs()).toEqual([]);
  world.file("home/.claude/teams/a/config.json", "{}");
  world.file("home/.claude/teams/b/config.json", "{}");
  world.file("home/.claude/teams/notes.txt", "");
  world.file("home/.claude/tasks/a/1.json", "{}");
  expect([...port().listTeamDirs()].sort()).toEqual(["a", "b"]);
  expect(port().hasTaskDir("a")).toBe(true);
  expect(port().removeTeamDir("a")).toBe(true);
  expect(port().removeTaskDir("a")).toBe(true);
  expect(port().listTeamDirs()).toEqual(["b"]);
  expect(port().hasTaskDir("a")).toBe(false);
});

test("only one reaper runs: a lock of a program that is gone does not count", async () => {
  const lock = port().acquirePidLock();
  expect(lock.acquired).toBe(true);
  expect(readFileSync(lock.pidFile, "utf8")).toBe(`${port().currentPid()}\n`);
  expect(port().acquirePidLock()).toMatchObject({ acquired: false, existingPid: process.pid });
  port().releasePidLock();
  expect(existsSync(lock.pidFile)).toBe(false);
  const gone = Bun.spawn(["true"]);
  await gone.exited;
  writeFileSync(lock.pidFile, `${gone.pid}\n`);
  expect(port().acquirePidLock().acquired).toBe(true);
});

test("writes its log with the time, and a log that cannot be written stops nothing", async () => {
  const log = world.path("reaper.log");
  port().appendLog(log, "closed %3");
  expect(readFileSync(log, "utf8")).toMatch(/^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\] closed %3\n$/);
  mkdirSync(world.path("folder"));
  expect(() => port().appendLog(world.path("folder"), "x")).not.toThrow();
  expect(port().nowTimeStr()).toMatch(/^\d\d:\d\d:\d\d$/);
  await port().sleepMs(1);
  await port().emitEvent("reaper.closed", { pane: "%3" });
  const entries = await world.durability.journal.read("teams:reaper:events");
  expect(entries.ok && entries.value.map((e) => e.data)).toEqual([{ pane: "%3" }]);
});
