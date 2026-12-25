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
  it("reads the loop of the newest attempt from what the pipeline prints", () => {
    withTempDir((dir) => {
      const log = join(dir, "issue-42.log");
      const attempt = (n: number) => `\n══ Shipwright daemon, attempt ${n}, 2026-12-25T14:44:45.297Z`;
      const round = (n: number, lines: number) => `▸ Iteration ${n}/10\n  Git: +${lines} insertions (progress: yes)`;
      writeFileSync(log, [attempt(1), round(7, 99), attempt(2), round(1, 12), round(3, 8)].join("\n"));
      expect(readLogIterationsFromFile(log)).toEqual({ iteration: 3, maxIterations: 10, linesWritten: 20 });
      writeFileSync(log, attempt(3));
      expect(readLogIterationsFromFile(log).iteration).toBe(0);
      expect(readLogIterationsFromFile(join(dir, "none.log")).iteration).toBe(0);
    });
  });

  it("says that tests pass or fail only after the run tested its change", () => {
    const stage = (type: string, name: string) => ({ issue: 7, type, stage: name });
    const started = { issue: 7, type: "pipeline.started" };
    const cardAfter = (events: Array<Record<string, unknown>>) => {
      const job = { issue: 7, title: "t", started_epoch: 1 };
      const { pipelines } = extractDaemonFleetSlice({
        daemonState: { active_jobs: [job] },
        now: 2,
        isPidAlive: () => true,
        readLogIterations: () => ({ iteration: 0, maxIterations: 20, linesWritten: 0 }),
      });
      extractEventFleetSlice(events, pipelines, {});
      return pipelines[0];
    };
    const passed = [started, stage("stage.completed", "build"), stage("stage.completed", "test")];
    expect(cardAfter(passed)).toMatchObject({ testsPassing: true, stagesDone: ["build", "test"] });
    expect(cardAfter([started, stage("stage.failed", "test")]).testsPassing).toBe(false);
    // The next run of the issue has tested nothing yet.
    const again = cardAfter([...passed, started]);
    expect(again.testsPassing).toBeUndefined();
    expect(again.stagesDone).toEqual([]);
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

  it("tells issue 7 of one repository from issue 7 of another by the process", () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, "run.json"), JSON.stringify({ pid: 12, issue: 7, updated_at: new Date().toISOString() }));
      const jobs = [
        { issue: "acme/api#7", pid: 11, title: "Add login" },
        { issue: "acme/web#7", pid: 12, title: "Fix logout" },
      ];
      const [agent] = readAgentsFromSources({
        ...{ daemonState: { active_jobs: jobs }, queryDbHeartbeats: () => null, heartbeatDir: dir },
      });
      expect(agent).toMatchObject({ issue: "acme/web#7", title: "Fix logout" });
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
