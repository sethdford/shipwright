import { describe, expect, test } from "bun:test";
import {
  computeFixFinalStatus,
  extractPrUrl,
  formatFixDuration,
  parseFixArgs,
  parseFixSession,
  parseReposFromText,
  sanitizeFixBranch,
  serializeFixSession,
} from "./fix";
import { renderFixDryRun, renderFixHelp, renderFixStatus, renderFixSummary } from "./fix-render";

describe("fix domain", () => {
  test("parses flags and positional goal", () => {
    const opts = parseFixArgs([
      "Update lodash",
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
    expect(opts.action).toBe("run");
    expect(opts.goal).toBe("Update lodash");
    expect(opts.repos).toEqual(["/a", "/b"]);
    expect(opts.template).toBe("hotfix");
    expect(opts.maxParallel).toBe(5);
    expect(opts.branchPrefix).toBe("hotfix/");
    expect(opts.model).toBe("sonnet");
    expect(opts.dryRun).toBe(true);
  });

  test("parses help and --status", () => {
    expect(parseFixArgs(["--help"]).action).toBe("help");
    expect(parseFixArgs(["help"]).action).toBe("help");
    expect(parseFixArgs(["--status"]).action).toBe("status");
  });

  test("strips comments and blank lines from repos file", () => {
    const repos = parseReposFromText("/a/api\n/b/web # comment\n# full comment\n\n");
    expect(repos).toEqual(["/a/api", "/b/web"]);
  });

  test("sanitizes branch names", () => {
    expect(sanitizeFixBranch("Update lodash to 4.17.21!")).toBe("update-lodash-to-4-17-21");
    expect(sanitizeFixBranch("A".repeat(80)).length).toBe(50);
  });

  test("extracts last PR url from logs", () => {
    expect(extractPrUrl("line\nhttps://github.com/org/repo/pull/42\ndone")).toBe(
      "https://github.com/org/repo/pull/42",
    );
    expect(extractPrUrl("no pr here")).toBe("-");
  });

  test("formats duration and computes status", () => {
    expect(formatFixDuration(45)).toBe("45s");
    expect(formatFixDuration(125)).toBe("2m 5s");
    expect(formatFixDuration(3661)).toBe("1h 1m 1s");
    expect(computeFixFinalStatus(2, 0)).toBe("completed");
    expect(computeFixFinalStatus(1, 1)).toBe("partial");
    expect(computeFixFinalStatus(0, 2)).toBe("failed");
  });

  test("round-trips fix session JSON", () => {
    const state = {
      goal: "Update deps",
      branch: "fix/update-deps",
      template: "fast",
      started: "2026-01-01T00:00:00Z",
      sessionId: "fix-123",
      status: "completed" as const,
      repos: [
        {
          name: "api",
          path: "/tmp/api",
          status: "pass" as const,
          prUrl: "-",
          duration: "1s",
          pid: 0,
        },
      ],
    };
    const parsed = parseFixSession(serializeFixSession(state));
    expect(parsed).toEqual(state);
  });

  test("renders help, dry-run, status, and summary", () => {
    expect(renderFixHelp()).toContain("--repos-from");
    const opts = parseFixArgs(["Update lodash", "--repos", "/tmp/api", "--dry-run"]);
    expect(renderFixDryRun(opts, ["/tmp/api"], "fix/update-lodash")).toContain("git checkout -b");
    expect(renderFixStatus([])).toContain("No fix sessions");
    const summary = renderFixSummary(
      {
        goal: "Update",
        branch: "fix/update",
        template: "fast",
        started: "2026-01-01T00:00:00Z",
        sessionId: "fix-1",
        status: "completed",
        repos: [
          { name: "api", path: "/tmp/api", status: "pass", prUrl: "-", duration: "2s", pid: 0 },
        ],
      },
      1,
      0,
      2,
      "/tmp/logs",
    );
    expect(summary).toContain("Fix Complete");
    expect(summary).toContain("Success: 1/1");
  });
});
