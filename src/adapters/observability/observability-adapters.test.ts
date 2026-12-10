import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRequest, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { FsLogsStore } from "./fs-logs-store";
import { FsStatusReader } from "./fs-status-reader";
import { FsVitalsStore } from "./fs-vitals-store";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function stubRunner(handler: (req: ProcessRequest) => ProcessResult): ProcessRunner {
  return { run: async (req) => handler(req) };
}

describe("observability adapters", () => {
  test("FsLogsStore lists, resolves, reads, and captures logs in isolated HOME", async () => {
    env = createTestEnv();
    const runner = stubRunner((req) => {
      if (req.argv[0] === "tmux" && req.argv[1] === "list-panes") {
        return {
          exitCode: 0,
          stdout: "s:1|claude-dev|%1|builder\n",
          stderr: "",
          timedOut: false,
        };
      }
      if (req.argv[0] === "tmux" && req.argv[1] === "capture-pane") {
        return { exitCode: 0, stdout: "line 1\n", stderr: "", timedOut: false };
      }
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
    });

    const store = new FsLogsStore(runner, env.home, () => new Date("2026-02-15T12:00:00Z"));
    expect(await store.logsDirExists()).toBe(false);
    await store.writeCapturedLog("claude-dev", "builder-20260215-120000.log", "hello\n");
    expect(await store.logsDirExists()).toBe(true);
    const teams = await store.listTeamDirs();
    expect(teams).toHaveLength(1);
    expect(teams[0]?.name).toBe("claude-dev");
    const found = await store.findTeamDir("dev");
    expect(found?.name).toBe("claude-dev");
    expect(await store.listTmuxPanes()).toHaveLength(1);
    expect(await store.captureTmuxPane("%1")).toBe("line 1\n");
  });

  test("FsStatusReader reads fixtures and subprocess mocks", async () => {
    env = createTestEnv();
    mkdirSync(join(env.home, ".claude", "teams", "alpha"), { recursive: true });
    writeFileSync(
      join(env.home, ".claude", "teams", "alpha", "config.json"),
      JSON.stringify({ members: [{ name: "lead" }, { name: "builder" }] }),
    );
    mkdirSync(join(env.home, ".claude", "tasks", "alpha"), { recursive: true });
    writeFileSync(
      join(env.home, ".claude", "tasks", "alpha", "t1.json"),
      JSON.stringify({ status: "completed" }),
    );
    writeFileSync(
      join(env.home, ".shipwright", "daemon-state.json"),
      JSON.stringify({ active_jobs: [{ issue: 42 }], queued: [7], completed: [] }),
    );
    writeFileSync(
      join(env.home, ".shipwright", "tracker-config.json"),
      JSON.stringify({ provider: "linear" }),
    );
    writeFileSync(
      join(env.home, ".shipwright", "team-config.json"),
      JSON.stringify({ dashboard_url: "http://localhost:8767" }),
    );

    const runner = stubRunner((req) => {
      if (req.argv[0] === "tmux") {
        return { exitCode: 0, stdout: "main:1|claude-alpha|2|1\n", stderr: "", timedOut: false };
      }
      if (req.argv[0] === "curl") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ total_online: 1, developers: [{ id: "dev1" }] }),
          stderr: "",
          timedOut: false,
        };
      }
      return { exitCode: 1, stdout: "", stderr: "", timedOut: false };
    });

    const reader = new FsStatusReader(runner, env.home);
    expect(await reader.listTmuxWindows()).toHaveLength(1);
    expect((await reader.listTeams())[0]?.members).toBe(2);
    expect((await reader.listTaskLists())[0]?.completed).toBe(1);
    expect((await reader.readDaemonState())?.active_jobs).toHaveLength(1);
    expect((await reader.readTrackerConfig())?.provider).toBe("linear");
    const devs = await reader.readConnectedDevelopers("json");
    expect(devs.status?.total_online).toBe(1);
  });

  test("FsVitalsStore reads progress, errors, budget, and persists score", async () => {
    env = createTestEnv();
    mkdirSync(join(env.home, ".shipwright", "progress"), { recursive: true });
    writeFileSync(
      join(env.home, ".shipwright", "progress", "issue-7.json"),
      JSON.stringify({ snapshots: [{ stage: "build", iteration: 1 }], no_progress_count: 0 }),
    );
    writeFileSync(
      join(env.home, ".shipwright", "budget.json"),
      JSON.stringify({ enabled: true, daily_budget_usd: 25 }),
    );
    const errLog = join(env.root, "error-log.jsonl");
    writeFileSync(
      errLog,
      `${JSON.stringify({ signature: "s1" })}\n${JSON.stringify({ signature: "s1" })}\n${JSON.stringify({ signature: "s2" })}\n`,
    );

    const runner = stubRunner(() => ({
      exitCode: 0,
      stdout: " 2 files changed, 45 insertions(+)\n",
      stderr: "",
      timedOut: false,
    }));
    const store = new FsVitalsStore(runner, env.home, env.root);
    expect(await store.readGitDiffInsertions()).toBe(45);
    expect(await store.readErrorStats(errLog)).toEqual({ total: 3, unique: 2 });
    expect(await store.readBudgetConfig()).toEqual({ enabled: true, dailyBudgetUsd: 25 });
    await store.writeLastHealthScore("7", 82);
    expect((await store.readProgress("7"))?.last_health_score).toBe(82);
  });
});
