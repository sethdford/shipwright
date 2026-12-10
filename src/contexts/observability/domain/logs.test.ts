import { describe, expect, test } from "bun:test";
import {
  countLines,
  formatCaptureTimestamp,
  formatLogTime,
  grepContent,
  isClaudeWindow,
  parseLogsArgs,
  sanitizeLogName,
} from "./logs";

describe("logs domain", () => {
  test("parseLogsArgs parses flags, positional team, and errors", () => {
    expect(parseLogsArgs(["--help"])).toEqual({ ok: true, kind: "help" });
    expect(parseLogsArgs(["-h"])).toEqual({ ok: true, kind: "help" });
    expect(parseLogsArgs(["--capture"])).toEqual({
      ok: true,
      kind: "run",
      request: { team: null, pane: null, grep: null, follow: false, capture: true },
    });
    expect(parseLogsArgs(["myteam", "--pane", "builder", "--grep", "ERROR"])).toEqual({
      ok: true,
      kind: "run",
      request: { team: "myteam", pane: "builder", grep: "ERROR", follow: false, capture: false },
    });
    expect(parseLogsArgs(["myteam", "-f"])).toEqual({
      ok: true,
      kind: "run",
      request: { team: "myteam", pane: null, grep: null, follow: true, capture: false },
    });
    expect(parseLogsArgs(["--pane"])).toEqual({
      ok: false,
      error: "--pane requires an agent name",
      showUsage: false,
    });
    expect(parseLogsArgs(["--grep"])).toEqual({
      ok: false,
      error: "--grep requires a pattern",
      showUsage: false,
    });
    expect(parseLogsArgs(["--bad"])).toEqual({
      ok: false,
      error: "Unknown option: --bad",
      showUsage: true,
    });
  });

  test("isClaudeWindow and sanitizeLogName", () => {
    expect(isClaudeWindow("claude-team-1")).toBe(true);
    expect(isClaudeWindow("CLAUDE-build")).toBe(true);
    expect(isClaudeWindow("editor")).toBe(false);
    expect(sanitizeLogName("a/b/c")).toBe("a-b-c");
  });

  test("timestamp formatters", () => {
    const d = new Date("2026-02-15T12:05:09Z");
    expect(formatCaptureTimestamp(d)).toBe("20260215-120509");
    expect(formatLogTime(d.getTime())).toBe("2026-02-15 12:05");
  });

  test("grepContent matches regex and falls back to literal on invalid regex", () => {
    const text = "INFO: ok\nERROR: failed\nWARN: [broken\n";
    expect(grepContent(text, "ERROR")).toEqual([{ lineNumber: 2, line: "ERROR: failed" }]);
    expect(grepContent(text, "[broken")).toEqual([{ lineNumber: 3, line: "WARN: [broken" }]);
    expect(countLines(text)).toBe(3);
    expect(countLines("")).toBe(0);
  });
});
