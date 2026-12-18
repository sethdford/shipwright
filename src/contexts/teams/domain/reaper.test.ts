import { describe, expect, test } from "bun:test";
import {
  findOrphanedTeams,
  formatIdleDuration,
  isClaudeWindow,
  parseReaperArgs,
  parseTmuxPaneLines,
  parseTmuxWindowLines,
  shouldReapPane,
} from "./reaper";

describe("reaper domain", () => {
  test("parseReaperArgs parses flags and rejects unknown/missing values", () => {
    expect(parseReaperArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseReaperArgs(["-h"])).toEqual({ kind: "help" });
    expect(parseReaperArgs(["--dry-run", "--verbose", "--grace-period", "30"])).toEqual({
      kind: "run",
      options: {
        watch: false,
        dryRun: true,
        verbose: true,
        interval: 5,
        gracePeriod: 30,
        logFile: "",
      },
    });
    expect(parseReaperArgs(["--log-file"]).kind).toBe("error");
    expect(parseReaperArgs(["--bogus"]).kind).toBe("error");
  });

  test("shouldReapPane implements the 5-step detection algorithm", () => {
    const base = {
      windowName: "claude-team",
      paneTitle: "worker-1",
      panePid: "100",
      currentCommand: "bash",
      paneActive: "0",
      paneIdle: 20,
      paneDead: false,
      paneId: "%1",
    };
    expect(shouldReapPane({ ...base, paneDead: true, currentCommand: "claude" }, 15).reap).toBe(
      true,
    );
    expect(shouldReapPane({ ...base, currentCommand: "claude" }, 15).reap).toBe(false);
    expect(shouldReapPane({ ...base, paneTitle: "" }, 15).reap).toBe(false);
    expect(shouldReapPane({ ...base, paneIdle: 5 }, 15).reap).toBe(false);
    expect(shouldReapPane({ ...base, paneIdle: 20 }, 15).reap).toBe(true);
  });

  test("parses tmux panes/windows, finds orphaned teams, and formats idle durations", () => {
    const panes = parseTmuxPaneLines(
      "claude-b|w2|2|bash|0|30|0|%2\nclaude-a|w1|1|claude|1|0|0|%1\n",
    );
    expect(panes.map((p) => p.windowName)).toEqual(["claude-a", "claude-b"]);
    expect(isClaudeWindow("claude-team")).toBe(true);
    expect(isClaudeWindow("editor")).toBe(false);

    const wins = parseTmuxWindowLines("main:1 claude-alpha 2\nmain:2 claude-empty 0\n");
    expect(wins).toHaveLength(2);
    expect(
      findOrphanedTeams(
        ["alpha", "stale"],
        wins.map((w) => w.name),
      ),
    ).toEqual(["stale"]);
    expect(formatIdleDuration(45)).toBe("45s");
    expect(formatIdleDuration(125)).toBe("2m 5s");
    expect(formatIdleDuration(3665)).toBe("1h 1m");
  });
});
