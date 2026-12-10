import { describe, expect, test } from "bun:test";
import type { StatusReader } from "../ports";
import { collectStatusHuman, collectStatusJson } from "./status";

function fakeStatusReader(overrides: Partial<StatusReader> = {}): StatusReader {
  return {
    listTmuxWindows: async () => [
      { session_window: "main:1", name: "claude-alpha", panes: 3, active: true, claude: true },
      { session_window: "main:2", name: "editor", panes: 1, active: false, claude: false },
    ],
    listTeams: async () => [{ name: "alpha", members: 3, has_config: true }],
    listTaskLists: async () => [
      { team: "alpha", total: 4, completed: 2, in_progress: 1, pending: 1 },
    ],
    readDaemonState: async () => ({
      running: false,
      pid: null,
      started_at: "2026-02-12T08:00:00Z",
      last_poll: "2026-02-12T10:01:00Z",
      active_jobs: [{ issue: 42, title: "Streaming" }],
      queued: [35, 36],
      recent_completions: [{ issue: 4, result: "success", duration: "5m" }],
    }),
    readWorktreePipelineState: async () => null,
    readRecentEvents: async () => [],
    readTrackerConfig: async () => ({ provider: "linear", url: null }),
    listHeartbeats: async () => [
      { job_id: "pipeline-42", stage: "build", timestamp: "2026-02-12T10:00:30Z", iteration: 3 },
    ],
    listRemoteMachines: async () => [{ name: "localhost", host: "127.0.0.1" }],
    readConnectedDevelopers: async () => ({
      status: { reachable: true, total_online: 1, developers: [{ id: "dev1" }] },
      dashboardUrl: "http://localhost:8767",
      curlAvailable: true,
    }),
    readDatabaseStatus: async () => null,
    now: () => new Date("2026-02-12T10:01:00Z"),
    ...overrides,
  };
}

describe("status application", () => {
  test("collectStatusJson produces all 11 top-level keys", async () => {
    const report = await collectStatusJson(fakeStatusReader(), "4.1.0");
    expect(Object.keys(report).sort()).toEqual([
      "connected_developers",
      "daemon",
      "database",
      "heartbeats",
      "issue_tracker",
      "remote_machines",
      "task_lists",
      "teams",
      "timestamp",
      "tmux_windows",
      "version",
    ]);
    expect(report.version).toBe("4.1.0");
    expect(report.timestamp).toBe("2026-02-12T10:01:00Z");
    expect(report.daemon?.active_jobs).toHaveLength(1);
    expect(report.connected_developers?.total_online).toBe(1);
  });

  test("collectStatusHuman formats readable output", async () => {
    const text = await collectStatusHuman(fakeStatusReader());
    expect(text).toContain("TMUX WINDOWS");
    expect(text).toContain("DAEMON PIPELINES");
    expect(text).toContain("CONNECTED DEVELOPERS");
  });
});
