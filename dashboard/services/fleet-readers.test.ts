import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractDaemonFleetSlice,
  extractEventFleetSlice,
  readAgentsFromSources,
  readDaemonStateFromSources,
  readLogIterationsFromFile,
} from "./fleet-readers.js";
import { readPipelineDetail, readWorktreeBranch } from "./pipeline-detail.js";

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "sw-fleet-readers-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("fleet-readers", () => {
  it("parses log iterations, insertions, and passing tests", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "issue-42.log"),
        "Iteration 1/10\n 12 insertions(+)\nIteration 3/10\n 8 insertions(+)\nTests: passed\n",
      );
      const parsed = readLogIterationsFromFile(join(dir, "issue-42.log"));
      expect(parsed).toEqual({
        iteration: 3,
        maxIterations: 10,
        linesWritten: 20,
        testsPassing: true,
      });
      expect(readLogIterationsFromFile(join(dir, "none.log")).iteration).toBe(0);
    });
  });

  it("prefers DB daemon state and falls back to JSON file", () => {
    withTempDir((dir) => {
      const stateFile = join(dir, "daemon-state.json");
      writeFileSync(stateFile, JSON.stringify({ pid: 123, active_jobs: [], queued: [7] }));
      const fromDb = readDaemonStateFromSources({
        queryDbRows: () => ({
          active: [{ job_id: "j1", issue_number: 11, title: "Fix", stage_name: "build" }],
          completed: [],
        }),
        stateFile,
      });
      expect((fromDb?.active_jobs as Array<Record<string, unknown>> | undefined)?.[0]?.issue).toBe(11);
      const fromFile = readDaemonStateFromSources({ queryDbRows: () => null, stateFile });
      expect(fromFile?.pid).toBe(123);
    });
  });

  it("classifies heartbeat statuses across active, idle, and stale", () => {
    withTempDir((dir) => {
      const now = 1_700_000_200;
      const iso = (sec: number) => new Date(sec * 1000).toISOString();
      writeFileSync(join(dir, "a1.json"), JSON.stringify({ issue: 1, updated_at: iso(now - 10) }));
      writeFileSync(join(dir, "a2.json"), JSON.stringify({ issue: 2, updated_at: iso(now - 60) }));
      writeFileSync(join(dir, "a3.json"), JSON.stringify({ issue: 3, updated_at: iso(now - 200) }));
      const agents = readAgentsFromSources({
        daemonState: { active_jobs: [{ issue: 1, title: "Auth", started_at: iso(now - 100) }] },
        queryDbHeartbeats: () => null,
        heartbeatDir: dir,
        now,
      });
      const byId = Object.fromEntries(agents.map((a) => [a.id, a]));
      expect(byId.a1.status).toBe("active");
      expect(byId.a1.title).toBe("Auth");
      expect(byId.a2.status).toBe("idle");
      expect(byId.a3.status).toBe("stale");
    });
  });

  it("builds daemon and event fleet slices", () => {
    const slice = extractDaemonFleetSlice({
      daemonState: {
        pid: 42,
        active_jobs: [{ issue: 5, title: "Ship", stage: "test", started_epoch: 900 }],
        queued: [9, { issue: 10, title: "Next", score: 8 }],
      },
      now: 1000,
      isPidAlive: () => true,
      readLogIterations: () => ({ iteration: 2, maxIterations: 5, linesWritten: 40, testsPassing: true }),
    });
    expect(slice.daemon.running).toBe(true);
    expect(slice.pipelines[0].elapsed_s).toBe(100);
    expect(slice.queue.map((q) => q.issue)).toEqual([9, 10]);

    const ev = extractEventFleetSlice(
      [
        { type: "stage.completed", issue: 5, stage: "build" },
        { type: "pipeline.completed", result: "success" },
        { type: "daemon.scale", from: 1, to: 3 },
      ],
      slice.pipelines,
      { 5: 1.25 },
    );
    expect(ev.scale.to).toBe(3);
    expect(ev.completed).toBe(1);
    expect(slice.pipelines[0].stagesDone).toEqual(["build"]);
    expect(slice.pipelines[0].cost).toBe(1.25);
  });
});

describe("pipeline-detail", () => {
  it("reads worktree branch and pipeline artifacts", () => {
    withTempDir((dir) => {
      mkdirSync(join(dir, ".git"), { recursive: true });
      writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/feat/v5\n");
      mkdirSync(join(dir, ".claude", "pipeline-artifacts"), { recursive: true });
      writeFileSync(join(dir, ".claude", "pipeline-artifacts", "plan.md"), "# Plan");
      expect(readWorktreeBranch(dir)).toBe("feat/v5");

      const detail = readPipelineDetail({
        issue: 7,
        events: [
          { type: "pipeline.started", issue: 7, ts_epoch: 100, ts: "2026-01-01T00:00:00Z" },
          { type: "stage.completed", issue: 7, stage: "plan", duration_s: 12, ts: "2026-01-01T00:00:12Z" },
          { type: "stage.started", issue: 7, stage: "build", ts: "2026-01-01T00:00:13Z" },
        ],
        daemonState: { active_jobs: [{ issue: 7, title: "Feature 7" }] },
        worktreeBase: dir,
        now: 160,
      });
      expect(detail.title).toBe("Feature 7");
      expect(detail.stage).toBe("build");
      expect(detail.branch).toBe("feat/v5");
      expect(detail.plan).toBe("# Plan");
      expect(detail.elapsed_s).toBe(60);
    });
  });
});
