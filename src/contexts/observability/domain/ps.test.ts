import { describe, expect, test } from "bun:test";
import {
  buildPsSnapshot,
  classifyProcessStatus,
  formatIdle,
  isClaudeWindowName,
  parsePsArgs,
  parseTmuxPaneLines,
  renderPsTable,
} from "./ps";

describe("ps domain", () => {
  test("parsePsArgs handles default, --json, help, and unknown options", () => {
    expect(parsePsArgs([])).toEqual({ ok: true, mode: "table" });
    expect(parsePsArgs(["--json"])).toEqual({ ok: true, mode: "json" });
    expect(parsePsArgs(["--help"])).toEqual({ ok: true, mode: "help" });
    expect(parsePsArgs(["-h"])).toEqual({ ok: true, mode: "help" });
    const bad = parsePsArgs(["--bogus"]);
    expect(bad.ok).toBe(false);
  });

  test("formatIdle formats seconds, minutes, and hours", () => {
    expect(formatIdle(0)).toBe("0s");
    expect(formatIdle(45)).toBe("45s");
    expect(formatIdle(120)).toBe("2m 0s");
    expect(formatIdle(301)).toBe("5m 1s");
    expect(formatIdle(4000)).toBe("1h 6m");
  });

  test("classifyProcessStatus distinguishes running, idle threshold, shells, and dead panes", () => {
    expect(classifyProcessStatus("claude", 30, false)).toBe("running");
    expect(classifyProcessStatus("node", 300, false)).toBe("running");
    expect(classifyProcessStatus("claude", 301, false)).toBe("idle");
    expect(classifyProcessStatus("bash", 5, false)).toBe("idle");
    expect(classifyProcessStatus("zsh", 0, false)).toBe("idle");
    expect(classifyProcessStatus("claude", 0, true)).toBe("dead");
  });

  test("parseTmuxPaneLines, buildPsSnapshot, and renderPsTable filter, sort, and summarize", () => {
    expect(isClaudeWindowName("claude-team")).toBe(true);
    expect(isClaudeWindowName("CLAUDE-dev")).toBe(true);
    expect(isClaudeWindowName("other-window")).toBe(false);

    const raw = [
      "other-window|shell|999|bash|1|5|0|%9",
      "claude-team|tester|12347|bash|0|500|0|%3",
      "claude-team|leader|12345|claude|1|30|0|%1",
      "claude-team|crashed|12348|node|0|4000|1|%4",
    ].join("\n");

    const snap = buildPsSnapshot(parseTmuxPaneLines(raw));
    expect(snap.groups.length).toBe(1);
    expect(snap.groups[0]?.agents.map((a) => a.agentName)).toEqual(["crashed", "leader", "tester"]);
    expect(snap.summary).toEqual({ running: 1, idle: 1, dead: 1, total: 3 });

    const out = renderPsTable(snap, new Date(2026, 0, 15, 10, 5, 0));
    expect(out).toContain("Shipwright — Process Status");
    expect(out).toContain("2026-01-15 10:05:00");
    expect(out).toContain("claude-team");
    expect(out).toContain("1 running");
    expect(out).toContain("1 idle");
    expect(out).toContain("1 dead");
    expect(out).toContain("(3 total)");
    expect(out).toContain("%1");
    expect(out).not.toContain("other-window");
  });
});
