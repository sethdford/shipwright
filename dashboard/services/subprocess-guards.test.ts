import { describe, expect, it, vi } from "vitest";
import {
  checkRemoteDaemonHealth,
  discoverGitRepoRoot,
  fetchGithubIssueSummary,
  readWorktreeChangedFiles,
  readWorktreeDiff,
  scaleRemoteDaemon,
  startLocalDaemon,
  stopLocalDaemon,
} from "./subprocess-guards";

describe("subprocess-guards service operations", () => {
  it("discoverGitRepoRoot returns trimmed path or null on failure", () => {
    expect(discoverGitRepoRoot(() => "/repo/root\n")).toBe("/repo/root");
    expect(
      discoverGitRepoRoot(() => {
        throw new Error("not a git repo");
      }),
    ).toBeNull();
  });

  it("readWorktreeDiff parses diff and stats with fallback to working tree diff", () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const runner = (file: string, args: string[]) => {
      calls.push({ file, args });
      if (args.includes("HEAD") && !args.includes("--stat")) {
        throw new Error("no HEAD");
      }
      if (args.includes("--stat")) {
        return " 2 files changed, 14 insertions(+), 3 deletions(-)\n";
      }
      return "diff --git a/a.ts b/a.ts\n";
    };
    const res = readWorktreeDiff("/tmp/wt", runner);
    expect(res.diff).toBe("diff --git a/a.ts b/a.ts");
    expect(res.stats).toEqual({
      files_changed: 2,
      insertions: 14,
      deletions: 3,
    });
    expect(calls.every((c) => c.file === "git")).toBe(true);
  });

  it("readWorktreeChangedFiles maps git status codes", () => {
    const res = readWorktreeChangedFiles(
      "/tmp/wt",
      () => "A\tnew.ts\nM\tedit.ts\nD\tgone.ts\n",
    );
    expect(res).toEqual([
      { path: "new.ts", status: "added" },
      { path: "edit.ts", status: "modified" },
      { path: "gone.ts", status: "deleted" },
    ]);
  });

  it("fetchGithubIssueSummary rejects invalid issue numbers without spawning", () => {
    const spy = vi.fn();
    expect(fetchGithubIssueSummary(0, spy)).toEqual({ configured: false });
    expect(fetchGithubIssueSummary(-5, spy)).toEqual({ configured: false });
    expect(spy).not.toHaveBeenCalled();
  });

  it("fetchGithubIssueSummary parses issue and PR rollup", () => {
    const runner = (_file: string, args: string[]) => {
      if (args[0] === "issue") {
        return JSON.stringify({
          title: "Fix bug",
          state: "OPEN",
          url: "https://gh/1",
        });
      }
      return JSON.stringify([
        {
          number: 99,
          state: "OPEN",
          url: "https://gh/pr/99",
          statusCheckRollup: [{ name: "ci", conclusion: "SUCCESS" }],
        },
      ]);
    };
    expect(fetchGithubIssueSummary(42, runner)).toEqual({
      configured: true,
      issue_title: "Fix bug",
      issue_state: "open",
      issue_url: "https://gh/1",
      pr_number: 99,
      pr_state: "open",
      pr_url: "https://gh/pr/99",
      checks: [{ name: "ci", status: "success" }],
    });
  });

  it("scaleRemoteDaemon validates ssh inputs and skips localhost", () => {
    const spy = vi.fn(() => "");
    scaleRemoteDaemon("alice", "localhost", "shipwright", 4, spy);
    scaleRemoteDaemon("bad;user", "example.com", "shipwright", 4, spy);
    expect(spy).not.toHaveBeenCalled();

    scaleRemoteDaemon("alice", "worker.example.com", "shipwright", 4, spy);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe("ssh");
  });

  it("checkRemoteDaemonHealth parses reachable and offline responses", () => {
    expect(
      checkRemoteDaemonHealth(
        "alice",
        "worker.example.com",
        "shipwright",
        () => "PID 123",
      ),
    ).toEqual({
      reachable: true,
      daemonRunning: true,
    });
    expect(
      checkRemoteDaemonHealth(
        "alice",
        "worker.example.com",
        "shipwright",
        () => "OFFLINE",
      ),
    ).toEqual({
      reachable: true,
      daemonRunning: false,
    });
    expect(
      checkRemoteDaemonHealth(
        "bad;user",
        "worker.example.com",
        "shipwright",
        () => "PID 1",
      ),
    ).toEqual({
      reachable: false,
      daemonRunning: false,
    });
  });

  it("startLocalDaemon and stopLocalDaemon pass argv arrays to shipwright", () => {
    const spy = vi.fn(() => "");
    startLocalDaemon(spy);
    stopLocalDaemon(spy);
    expect(spy.mock.calls[0]?.slice(0, 2)).toEqual([
      "shipwright",
      ["daemon", "start", "--detach"],
    ]);
    expect(spy.mock.calls[1]?.slice(0, 2)).toEqual([
      "shipwright",
      ["daemon", "stop"],
    ]);
  });
});
