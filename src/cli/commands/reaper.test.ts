import { describe, expect, test } from "bun:test";
import type { ReaperPort } from "../../contexts/teams";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { reaperCommand } from "./reaper";

function makePort(overrides: Partial<ReaperPort> = {}): ReaperPort {
  return {
    listPanes: async () => [],
    listWindows: async () => [],
    killPane: async () => true,
    killWindow: async () => true,
    listTeamDirs: () => [],
    hasTaskDir: () => false,
    removeTeamDir: () => true,
    removeTaskDir: () => true,
    appendLog: () => {},
    acquirePidLock: () => ({ acquired: true, pidFile: "/tmp/.sw-reaper.pid" }),
    releasePidLock: () => {},
    currentPid: () => 4242,
    nowTimeStr: () => "12:00:00",
    sleepMs: async () => {},
    emitEvent: async () => {},
    ...overrides,
  };
}

describe("reaper CLI command", () => {
  test("help and unknown option handling", async () => {
    const io = captureIO();
    expect(
      await reaperCommand.run(
        ["--help"],
        commandContext(io, undefined, {}, undefined, { reaper: makePort() }),
      ),
    ).toBe(0);
    expect(io.outLines.join("\n")).toContain("DETECTION ALGORITHM");

    const ioErr = captureIO();
    expect(
      await reaperCommand.run(
        ["--nonexistent"],
        commandContext(ioErr, undefined, {}, undefined, { reaper: makePort() }),
      ),
    ).toBe(1);
    expect(ioErr.errLines.join("\n")).toContain("Unknown option");
  });

  test("oneshot reaps idle/zombie panes, skips running agents, and cleans orphaned team dirs", async () => {
    const killedPanes: string[] = [];
    const removedTeams: string[] = [];
    const port = makePort({
      listPanes: async () => [
        {
          windowName: "claude-team",
          paneTitle: "done-worker",
          panePid: "10",
          currentCommand: "bash",
          paneActive: "0",
          paneIdle: 40,
          paneDead: false,
          paneId: "%1",
        },
        {
          windowName: "claude-team",
          paneTitle: "live-worker",
          panePid: "11",
          currentCommand: "claude",
          paneActive: "1",
          paneIdle: 50,
          paneDead: false,
          paneId: "%2",
        },
      ],
      killPane: async (id) => {
        killedPanes.push(id);
        return true;
      },
      listTeamDirs: () => ["orphaned"],
      removeTeamDir: (name) => {
        removedTeams.push(name);
        return true;
      },
    });
    const io = captureIO();
    expect(
      await reaperCommand.run(
        ["--verbose"],
        commandContext(io, undefined, {}, undefined, { reaper: port }),
      ),
    ).toBe(0);
    expect(killedPanes).toEqual(["%1"]);
    expect(removedTeams).toEqual(["orphaned"]);
    expect(io.outLines.join("\n")).toContain("Reaped 1 pane(s), skipped 1.");
  });
});
