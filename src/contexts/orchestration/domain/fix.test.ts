import { describe, expect, test } from "bun:test";
import { eventLine } from "../../../shared/kernel/event-log";
import { formatDuration } from "../../../shared/kernel/text";
import {
  expandTilde,
  extractPrUrl,
  parseFixArgs,
  parseFixState,
  parseReposFile,
  renderFixHelp,
  sanitizeBranchName,
  serializeFixState,
} from "./fix";

describe("fix domain", () => {
  test("parses CLI args, repos list, and flags", () => {
    expect(parseFixArgs(["help"])).toEqual({ kind: "help" });
    expect(parseFixArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseFixArgs(["--status"])).toEqual({ kind: "status" });
    const parsed = parseFixArgs([
      "Update deps",
      "--repos",
      "/a,/b",
      "--pipeline",
      "hotfix",
      "--max-parallel",
      "5",
      "--branch-prefix",
      "hotfix/",
      "--model",
      "sonnet",
      "--dry-run",
    ]);
    expect(parsed.kind).toBe("run");
    if (parsed.kind === "run") {
      expect(parsed.opts.goal).toBe("Update deps");
      expect(parsed.opts.repos).toEqual(["/a", "/b"]);
      expect(parsed.opts.template).toBe("hotfix");
      expect(parsed.opts.maxParallel).toBe(5);
      expect(parsed.opts.branchPrefix).toBe("hotfix/");
      expect(parsed.opts.model).toBe("sonnet");
      expect(parsed.opts.dryRun).toBe(true);
    }
  });

  test("sanitizes branch names, parses repos file, and formats durations/events", () => {
    expect(sanitizeBranchName("Update lodash to 4.17.21!")).toBe("update-lodash-to-4-17-21");
    expect(parseReposFile("/a\n# comment\n  /b  # inline\n\n")).toEqual(["/a", "/b"]);
    expect(expandTilde("~/api", "/home/u")).toBe("/home/u/api");
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(125)).toBe("2m 5s");
    expect(formatDuration(3665)).toBe("1h 1m 5s");
    expect(extractPrUrl("log\nhttps://github.com/o/r/pull/42\ndone")).toBe(
      "https://github.com/o/r/pull/42",
    );
    expect(extractPrUrl("no pr")).toBe("-");
    expect(JSON.parse(eventLine("2026-01-01T00:00:00Z", "fix.started", { repos: 2 }))).toEqual({
      ts: "2026-01-01T00:00:00Z",
      type: "fix.started",
      repos: 2,
    });
    const state = parseFixState(
      serializeFixState({
        goal: "g",
        branch: "fix/g",
        template: "fast",
        started: "2026-01-01T00:00:00Z",
        session_id: "fix-1",
        status: "completed",
        repos: [],
      }),
    );
    expect(state?.goal).toBe("g");
    expect(renderFixHelp()).toContain("shipwright fix");
  });
});
