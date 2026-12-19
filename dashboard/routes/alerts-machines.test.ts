// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { handleAlertsAndPredictionsRoute } from "./alerts";
import { handleInterventionsAndDaemonRoute } from "./interventions";
import { handleLogsAndInspectRoute } from "./logs";
import { handleMachinesAndTokensRoute } from "./machines";

describe("dashboard modular routes (alerts, interventions, logs, machines)", () => {
  it("computes budget, queue, and prediction responses", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-alerts-"));
    try {
      const deps = {
        heartbeatDir: dir,
        readEvents: () => [],
        readDaemonState: () => ({ queued: Array.from({ length: 12 }, (_, i) => i) }),
        getCostInfo: () => ({ pct_used: 96, today_spent: 96, daily_budget: 100, total_spent: 10 }),
        getFleetState: () => ({ pipelines: [{ issue: 42, stage: "build", iteration: 1, maxIterations: 10, cost: 1 }] }),
        getMetricsHistory: () => ({ success_rate: 90, stage_durations: { build: 120 }, total_completed: 4, total_failed: 0 }),
      };
      const alertRes = handleAlertsAndPredictionsRoute(new Request("http://localhost/api/alerts"), "/api/alerts", deps);
      expect(alertRes?.status).toBe(200);
      const alertJson = (await alertRes?.json()) as { alerts: Array<{ type: string }> };
      expect(alertJson.alerts.map((a) => a.type)).toEqual(["budget_warning", "queue_depth"]);

      const predRes = handleAlertsAndPredictionsRoute(new Request("http://localhost/api/predictions/42"), "/api/predictions/42", deps);
      const predJson = (await predRes?.json()) as { eta_s: number; success_probability: number };
      expect(predJson.eta_s).toBeGreaterThan(0);
      expect(predJson.success_probability).toBeGreaterThan(0.5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles machine registration, listing, and deletion cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-mach-"));
    try {
      const store = { machines: [] as Array<Record<string, unknown>> };
      const deps = {
        daemonStatePath: join(dir, "daemon.json"),
        machineHealthFile: join(dir, "health.json"),
        joinTokensFile: join(dir, "tokens.json"),
        readFileOr: () => "",
        readMachinesFile: () => store,
        writeMachinesFile: (d: { machines: Array<Record<string, unknown>> }) => { store.machines = d.machines; },
        getMachines: () => ({ machines: store.machines }),
        getAgents: () => [],
        enrichMachineHealth: (m: Record<string, unknown>) => ({ ...m, status: "online" }),
        validateMachineFields: () => null,
        scaleRemoteDaemon: () => {},
        checkRemoteDaemonHealth: () => ({ reachable: true, daemonRunning: true }),
        validateDashboardUrl: (u: string) => u,
        joinCommand: (u: string) => `sw join ${u}`,
        readJoinTokensFile: () => [],
        sanitizeJoinTokenMetadata: (t: unknown) => t,
      };
      const url = new URL("http://localhost:8767/api/machines");
      const postRes = await handleMachinesAndTokensRoute(
        new Request(url, { method: "POST", body: JSON.stringify({ name: "m1", host: "127.0.0.1" }) }),
        "/api/machines",
        url,
        deps,
      );
      expect(postRes?.status).toBe(200);
      expect(store.machines).toHaveLength(1);

      const delRes = await handleMachinesAndTokensRoute(
        new Request("http://localhost:8767/api/machines/m1", { method: "DELETE" }),
        "/api/machines/m1",
        new URL("http://localhost:8767/api/machines/m1"),
        deps,
      );
      expect(delRes?.status).toBe(200);
      expect(store.machines).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles daemon pause/resume and log reading", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-int-"));
    try {
      const logsDir = join(dir, "logs");
      writeFileSync(join(dir, "daemon.json"), JSON.stringify({ pid: 0 }));
      const audits: string[] = [];
      const intDeps = {
        home: dir,
        daemonStatePath: join(dir, "daemon.json"),
        readDaemonState: () => null,
        activeJob: () => null,
        runBulkIntervention: async () => [],
        runActions: async () => [],
        treeOk: () => true,
        runEmergencyBrake: async () => ({ ok: true }),
        startLocalDaemon: () => {},
        stopLocalDaemon: () => {},
        signalPid: () => {},
        auditActor: () => "tester",
        appendAuditLog: (a: string) => { audits.push(a); },
      };
      const pauseRes = await handleInterventionsAndDaemonRoute(
        new Request("http://localhost/api/daemon/pause", { method: "POST" }),
        "/api/daemon/pause",
        intDeps,
      );
      expect(pauseRes?.status).toBe(200);
      const resumeRes = await handleInterventionsAndDaemonRoute(
        new Request("http://localhost/api/daemon/resume", { method: "POST" }),
        "/api/daemon/resume",
        intDeps,
      );
      expect(resumeRes?.status).toBe(200);
      expect(audits).toEqual(["daemon-control", "daemon-control"]);

      const logRes = handleLogsAndInspectRoute(new Request("http://localhost/api/events/7"), "/api/events/7", {
        home: dir,
        logsDir,
        readFileOr: () => "",
        stripAnsi: (s) => s,
        findWorktreeBase: () => null,
        readWorktreeDiff: () => ({ diff: "", stats: {} }),
        readWorktreeChangedFiles: () => [],
        readEvents: () => [
          { ts: "2026-12-19T00:00:00Z", issue: 7, type: "stage.started" },
          { ts: "2026-12-19T00:01:00Z", issue: 8, type: "stage.started" },
        ],
        getPlanContent: () => ({}),
        ghCached: (_k, fn) => fn(),
        fetchGithubIssueSummary: () => ({}),
        evaluateBreakerSnapshot: () => ({ state: "closed" }),
        resolveArtifactContent: () => ({ found: false }),
        createLogSseResponse: () => new Response(""),
      });
      const logJson = (await logRes?.json()) as { events: Array<{ issue: number }> };
      expect(logJson.events).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
