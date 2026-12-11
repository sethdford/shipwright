import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  claimAndDispatchOne,
  createWorkerLoopState,
  DEFAULT_DAEMON_CONFIG,
  PAUSE_LABEL,
  parseDaemonConfig,
  pollAndEnqueueIssues,
  reapAndHeartbeatActive,
  type SafetyPorts,
} from "../../contexts/orchestration";
import { createFakeDaemonPorts } from "../../testing/fake-daemon-ports";
import { fixedCosts, MemoryPauseFlag } from "../../testing/fake-safety-ports";
import { GithubTwin } from "../../testing/github-twin";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { GhGithubWriter } from "../github/gh-github-writer";
import { GhOpenIssues } from "../github/gh-open-issues";
import { GhPauseLabel } from "../github/gh-pause-label";
import { GhPullRequests } from "../github/gh-pull-requests";
import { GhRunHistory } from "../github/gh-run-history";
import { GhDaemonIssueSource } from "./gh-daemon-issues";
import { buildPipelineArgv, buildWorkerEnv } from "./process-daemon-worker";

const NOW = Date.parse("2026-10-16T12:00:00Z");

let testEnv: TestEnv | undefined;

afterEach(() => {
  testEnv?.cleanup();
  testEnv = undefined;
});

function makeRealSafetyOnTwin(twin: GithubTwin, nowMs: () => number): SafetyPorts {
  const gh = twin.ghRunner();
  return {
    now: nowMs,
    runs: new GhRunHistory(gh),
    pauseFlag: new MemoryPauseFlag(),
    pauseLabel: new GhPauseLabel(gh),
    github: new GhGithubWriter(gh),
    costs: fixedCosts(null),
    pulls: new GhPullRequests(gh),
    issues: new GhOpenIssues(gh),
  };
}

describe("daemon end-to-end offline flows against GithubTwin + SqliteDurability", () => {
  test("polls, checks real gates, dispatches, reaps success, and mutates twin labels offline", async () => {
    testEnv = createTestEnv();
    const db = SqliteDurability.open(join(testEnv.stateDir, "daemon-twin.sqlite"));
    const twin = new GithubTwin({ now: () => NOW });
    try {
      const dep = twin.store.createIssue({ title: "Prerequisite", labels: ["shipwright"] });
      const blocked = twin.store.createIssue({
        title: "Blocked task",
        body: `Depends on #${dep.number}`,
        labels: ["shipwright"],
      });
      const ready = twin.store.createIssue({
        title: "Ready high-priority fix",
        body: "Fix timeout handling",
        labels: ["shipwright", "p0"],
      });
      twin.store.createIssue({
        title: "Already running",
        labels: ["shipwright", "in-progress"],
      });
      twin.store.addWorkflowRun({
        status: "completed",
        conclusion: "success",
        createdAt: new Date(NOW - 60_000).toISOString(),
        startedAt: new Date(NOW - 60_000).toISOString(),
        updatedAt: new Date(NOW - 30_000).toISOString(),
      });

      const gh = twin.ghRunner();
      const { ports: basePorts, controls } = createFakeDaemonPorts({
        durability: db,
        safety: makeRealSafetyOnTwin(twin, () => NOW),
      });
      const ports = {
        ...basePorts,
        githubWriter: new GhGithubWriter(gh, db.sideEffects),
        issues: new GhDaemonIssueSource(gh),
        now: () => NOW,
      };
      const state = createWorkerLoopState(2);

      // Only the ready issue and prerequisite (not blocked, not in-progress) are eligible.
      const enqueued = await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, {
        noGithub: false,
      });
      expect(enqueued).toBe(2);
      expect(blocked.number).toBe(2);

      // Priority sorting dispatches the p0 ready issue first and labels it in-progress in twin.
      const dispatched = await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
        noGithub: false,
        workerId: "twin-worker-1",
      });
      expect(dispatched).toBe(true);
      expect(state.active.has(ready.number)).toBe(true);
      expect(twin.store.getIssue(ready.number)?.labels).toContain("in-progress");

      // Worker exits 0 -> reap removes watch label, adds pipeline/complete in twin, marks succeeded.
      controls.pollResults.set(ready.number, { state: "exited", exitCode: 0, logTail: "ok" });
      const reaped = await reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, {
        noGithub: false,
      });
      expect(reaped).toBe(1);
      const updated = twin.store.getIssue(ready.number);
      expect(updated?.labels).toContain("pipeline/complete");
      expect(updated?.labels).not.toContain("shipwright");

      // Opening an issue with PAUSE_LABEL in twin immediately closes the dispatch gate.
      twin.store.createIssue({ title: "Emergency pause", labels: [PAUSE_LABEL] });
      const blockedByPause = await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
        noGithub: false,
        workerId: "twin-worker-1",
      });
      expect(blockedByPause).toBe(false);
    } finally {
      db.close();
    }
  });

  test("escalates auth failure with fenced comment/label and detects draft PR via twin", async () => {
    testEnv = createTestEnv();
    const db = SqliteDurability.open(join(testEnv.stateDir, "daemon-escalate.sqlite"));
    const twin = new GithubTwin({ now: () => NOW });
    try {
      const issue = twin.store.createIssue({
        title: "Auth failure case",
        labels: ["shipwright"],
      });
      const draftPr = twin.store.createPull({
        title: `WIP #${issue.number}`,
        headRef: `daemon/issue-${issue.number}`,
        headSha: "a".repeat(40),
        baseSha: "b".repeat(40),
        draft: true,
      });

      const gh = twin.ghRunner();
      const issueSource = new GhDaemonIssueSource(gh);
      const foundDraft = await issueSource.findDraftPrForIssue(issue.number);
      expect(foundDraft.ok && foundDraft.value).toBe(draftPr.number);

      const { ports: basePorts, controls } = createFakeDaemonPorts({
        durability: db,
        safety: makeRealSafetyOnTwin(twin, () => NOW),
      });
      const ports = {
        ...basePorts,
        githubWriter: new GhGithubWriter(gh, db.sideEffects),
        issues: issueSource,
        now: () => NOW,
      };
      const state = createWorkerLoopState(1);

      await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });
      await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
        noGithub: false,
        workerId: "twin-worker-2",
      });
      controls.pollResults.set(issue.number, {
        state: "exited",
        exitCode: 1,
        logTail: "API Error: 401 unauthorized",
      });
      await reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });

      const after = twin.store.getIssue(issue.number);
      expect(after?.labels).toContain("pipeline/failed");
      expect(after?.comments).toHaveLength(1);
      expect(after?.comments[0]?.body).toContain("shipwright-idempotency-key");
    } finally {
      db.close();
    }
  });

  test("daemon config parses ADR-0006 sandbox defaults and propagates them to sw pipeline workers", () => {
    testEnv = createTestEnv();
    const scriptDir = join(testEnv.root, "scripts");
    mkdirSync(scriptDir, { recursive: true });
    writeFileSync(join(scriptDir, "sw"), "#!/usr/bin/env bash\n");

    const parsed = parseDaemonConfig({
      sandbox: {
        mode: "bwrap",
        image: "ghcr.io/sethdford/shipwright-agent:latest",
        strict: true,
      },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.sandbox).toEqual({
      mode: "bwrap",
      image: "ghcr.io/sethdford/shipwright-agent:latest",
      strict: true,
    });

    const spec = {
      issue: 42,
      title: "Sandboxed work",
      template: "autonomous",
      baseBranch: "main",
      model: "opus",
      effortLevel: "high",
      fallbackModel: "sonnet",
      skipGates: true,
      retryAttempt: 0,
      sandbox: parsed.value.sandbox,
    };
    expect(buildPipelineArgv(scriptDir, spec).slice(0, 3)).toEqual([
      join(scriptDir, "sw"),
      "pipeline",
      "start",
    ]);

    const workerEnv = buildWorkerEnv({ PATH: "/usr/bin" }, testEnv.stateDir, spec);
    expect(workerEnv.SW_AGENT_SANDBOX).toBe("bwrap");
    expect(workerEnv.SW_AGENT_SANDBOX_STRICT).toBe("1");
    expect(workerEnv.SHIPWRIGHT_STATE_DIR).toBe(testEnv.stateDir);

    // Explicit host env var takes precedence over daemon-config sandbox mode.
    const overrideEnv = buildWorkerEnv(
      { PATH: "/usr/bin", SW_AGENT_SANDBOX: "off" },
      testEnv.stateDir,
      spec,
    );
    expect(overrideEnv.SW_AGENT_SANDBOX).toBe("off");
  });
});
