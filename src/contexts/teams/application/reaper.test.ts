import { describe, expect, test } from "bun:test";
import { parseReaperArgs, type TmuxPaneRow } from "../domain/reaper";
import type { ReaperPort } from "../reaper-ports";
import { runReaper } from "./reaper";

const pane = (paneId: string, more: Partial<TmuxPaneRow> = {}): TmuxPaneRow => ({
  windowName: "claude-a",
  paneTitle: `worker ${paneId}`,
  panePid: "1",
  currentCommand: "bash",
  paneActive: "0",
  paneIdle: 99,
  paneDead: false,
  paneId,
  ...more,
});

function world(overrides: Partial<ReaperPort> = {}) {
  const did: string[] = [];
  const log: string[] = [];
  const lines: string[] = [];
  const yes = (what: string) => (name: string) => did.push(`${what} ${name}`) > 0;
  const port: ReaperPort = {
    listPanes: async () => [
      pane("%1"),
      pane("%2", { currentCommand: "claude" }),
      pane("%3", { windowName: "editor" }),
      pane("%4", { paneDead: true, paneTitle: "" }),
    ],
    listWindows: async () => [
      { target: "s:1", name: "claude-a", paneCount: 1 },
      { target: "s:2", name: "claude-old", paneCount: 0 },
      { target: "s:3", name: "mine", paneCount: 0 },
    ],
    killPane: async (id) => yes("pane")(id),
    killWindow: async (target) => yes("window")(target),
    listTeamDirs: () => ["a", "gone"],
    hasTaskDir: () => true,
    removeTeamDir: yes("team"),
    removeTaskDir: yes("tasks"),
    appendLog: (_file, message) => void log.push(message),
    acquirePidLock: () => ({ acquired: true, pidFile: "reaper.pid" }),
    releasePidLock: () => void did.push("unlock"),
    currentPid: () => 1,
    nowTimeStr: () => "12:00:00",
    sleepMs: async () => {},
    emitEvent: async () => {},
    ...overrides,
  };
  const io = { out: (l: string) => void lines.push(l), err: (l: string) => void lines.push(l) };
  const run = (args: string[], rounds?: number) =>
    runReaper(parseReaperArgs(args), port, io, rounds);
  return { run, did, log, said: () => lines.join("\n") };
}

describe("reaper", () => {
  test("ends what is finished, and nothing that belongs to somebody else", async () => {
    const w = world();
    expect(await w.run(["--log-file", "l"])).toBe(0);
    expect(w.did).toEqual(["pane %1", "pane %4", "window s:2", "team gone", "tasks gone"]);
    expect(w.said()).toContain("Reaped 2 pane(s), skipped 1.");
    expect(w.log.map((line) => line.split(" ")[0])).toEqual([
      "REAP",
      "REAP",
      "KILL_WINDOW",
      "CLEAN_TEAM",
      "CLEAN_TASKS",
    ]);
  });

  test("a dry run says all of it and does none of it", async () => {
    const w = world();
    expect(await w.run(["--dry-run", "--verbose"])).toBe(0);
    expect(w.did).toEqual([]);
    const said = w.said();
    for (const words of [
      "Would reap: <untitled> (%4)",
      "skip: worker %2",
      "Would kill empty window: claude-old",
      "Would remove team dir: gone/",
      "Would remove task dir: gone/",
      "Would reap 2 pane(s)",
    ]) {
      expect(said).toContain(words);
    }
  });

  test("a pane that could not be ended is not counted as ended", async () => {
    const w = world({ killPane: async () => false });
    expect(await w.run([])).toBe(1);
    expect(w.said()).toContain("Reaped 0 pane(s); 2 could not be ended.");
  });

  test("nothing to do", async () => {
    const w = world({ listPanes: async () => [], listTeamDirs: () => [] });
    expect(await w.run([])).toBe(0);
    expect(w.said()).toContain("No Claude team panes found.");
    expect(await w.run(["--dry-run"])).toBe(0);
  });

  test("watching goes on until it is stopped, and then gives back its lock", async () => {
    let round = 0;
    const waits: number[] = [];
    const w = world({
      listPanes: async () => (round++ === 0 ? [pane("%1")] : []),
      sleepMs: async (ms) => void waits.push(ms),
    });
    expect(await w.run(["--watch", "--verbose", "--log-file", "l", "--interval", "7"], 2)).toBe(0);
    expect(w.did[0]).toBe("pane %1");
    expect(w.did.at(-1)).toBe("unlock");
    expect(waits).toEqual([7000]);
    expect(w.log[0]).toContain("START interval=7");
    expect(w.log.at(-1)).toContain("SCAN reaped=1");
    expect(w.said()).toContain("[12:00:00] scanned 0, all healthy");
  });

  test("a second watcher does not start", async () => {
    const w = world({
      acquirePidLock: () => ({ acquired: false, existingPid: 8, pidFile: "reaper.pid" }),
    });
    expect(await w.run(["--watch"], 1)).toBe(1);
    expect(w.said()).toContain("already running (PID 8)");
    expect(w.did).toEqual([]);
  });

  test("help and bad options", async () => {
    const w = world();
    expect(await w.run(["--help"])).toBe(0);
    for (const args of [["--interval"], ["--grace-period", "x"], ["--log-file"], ["--all"]]) {
      expect(await w.run(args)).toBe(1);
    }
    expect(w.did).toEqual([]);
  });
});
