// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { handleInterventionsAndDaemonRoute, type InterventionsRouteDeps } from "./interventions.js";

function makeDeps(home: string, worktreeRepo: string): InterventionsRouteDeps {
  return {
    home,
    readDaemonState: () => ({
      active_jobs: [{ issue: 42, pid: 9999, repo: worktreeRepo, worktree: "wt-42" }],
    }),
    activeJob: () => ({ issue: 42, pid: 9999 }),
    runBulkIntervention: vi.fn(async () => []),
    runActions: vi.fn(async () => [{ issue: 42, ok: true, signalled: [9999], failed: [] } as never]),
    answerRun: vi.fn(async () => {}),
    treeOk: () => true,
    runEmergencyBrake: vi.fn(async () => ({ ok: true })),
    startLocalDaemon: vi.fn(async () => {}),
    stopLocalDaemon: vi.fn(async () => {}),
    auditActor: () => "operator",
    appendAuditLog: vi.fn(),
  };
}

describe("handleInterventionsAndDaemonRoute (#8721)", () => {
  it("rejects the retired skip action with 400 and does not write skip-stage.txt", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "sw-interventions-"));
    try {
      const repo = join(tmp, "repo");
      mkdirSync(join(repo, "wt-42"), { recursive: true });
      const deps = makeDeps(tmp, repo);
      const req = new Request("http://127.0.0.1:8767/api/intervention/42/skip", { method: "POST" });
      const res = await handleInterventionsAndDaemonRoute(req, "/api/intervention/42/skip", deps);
      expect(res?.status).toBe(400);
      expect(await res?.json()).toEqual({ error: "Unknown action" });
      expect(existsSync(join(repo, "wt-42", ".claude", "pipeline-artifacts", "skip-stage.txt"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  const stop = async (deps: InterventionsRouteDeps) => {
    const path = "/api/daemon/stop";
    const res = await handleInterventionsAndDaemonRoute(new Request(`http://127.0.0.1:8767${path}`, { method: "POST" }), path, deps);
    return { status: res?.status, body: await res?.json() };
  };

  it("stops the daemon through shipwright, and says so when that failed", async () => {
    const deps = { ...makeDeps("/nowhere", "/nowhere"), readDaemonState: () => ({ pid: 12, running: true }) };
    expect(await stop(deps)).toEqual({ status: 200, body: { ok: true, action: "stopped", pid: 12 } });
    const stopLocalDaemon = async () => Promise.reject(new Error("No daemon PID file found"));
    expect(await stop({ ...deps, stopLocalDaemon })).toEqual({
      status: 500,
      body: { ok: false, error: "No daemon PID file found" },
    });
    expect(deps.appendAuditLog).toHaveBeenCalledTimes(1);
  });

  const send = (deps: InterventionsRouteDeps, message: unknown) => {
    const path = "/api/intervention/42/message";
    const req = new Request(`http://127.0.0.1:8767${path}`, { method: "POST", body: JSON.stringify({ message }) });
    return handleInterventionsAndDaemonRoute(req, path, deps);
  };

  it("hands a message to shipwright, which knows the run", async () => {
    const deps = makeDeps("/nowhere", "/nowhere");
    const res = await send(deps, "check edge case");
    expect(res?.status).toBe(200);
    expect(deps.answerRun).toHaveBeenCalledWith("message", 42, "check edge case");
  });

  it("does not say that a message was sent when nobody would read it", async () => {
    const answerRun = vi.fn(async () => {
      throw new Error("No run of issue #42 is open");
    });
    const deps = { ...makeDeps("/nowhere", "/nowhere"), answerRun };
    const res = await send(deps, "too late");
    expect(res?.status).toBe(500);
    expect(await res?.json()).toEqual({ error: "Error: No run of issue #42 is open" });
    expect((await send(deps, "  "))?.status).toBe(400);
    expect(deps.appendAuditLog).not.toHaveBeenCalled();
  });

  it("tells the daemon that a stopped run must not start again, before it stops the process", async () => {
    const order: string[] = [];
    const deps: InterventionsRouteDeps = {
      ...makeDeps("/nowhere", "/nowhere"),
      answerRun: async (verb, issue) => void order.push(`${verb} ${issue}`),
      runActions: async () => {
        order.push("stop");
        return [{ pid: 9999, signalled: [9999], failed: [] }];
      },
    };
    const path = "/api/intervention/42/abort";
    const req = new Request(`http://127.0.0.1:8767${path}`, { method: "POST" });
    expect((await handleInterventionsAndDaemonRoute(req, path, deps))?.status).toBe(200);
    expect(order).toEqual(["reject 42", "stop"]);
  });
});
