// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { handleInterventionsAndDaemonRoute, type InterventionsRouteDeps } from "./interventions.js";

function makeDeps(home: string, worktreeRepo: string): InterventionsRouteDeps {
  return {
    home,
    daemonStatePath: join(home, ".shipwright", "daemon-state.json"),
    readDaemonState: () => ({
      active_jobs: [{ issue: 42, pid: 9999, repo: worktreeRepo, worktree: "wt-42" }],
    }),
    activeJob: () => ({ issue: 42, pid: 9999 }),
    runBulkIntervention: vi.fn(async () => []),
    runActions: vi.fn(async () => [{ issue: 42, ok: true, signalled: [9999], failed: [] } as never]),
    treeOk: () => true,
    runEmergencyBrake: vi.fn(async () => ({ ok: true })),
    startLocalDaemon: vi.fn(),
    stopLocalDaemon: vi.fn(),
    signalPid: vi.fn(),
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

  it("still accepts message interventions and writes human-message.txt", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "sw-interventions-"));
    try {
      const repo = join(tmp, "repo");
      mkdirSync(join(repo, "wt-42"), { recursive: true });
      const deps = makeDeps(tmp, repo);
      const req = new Request("http://127.0.0.1:8767/api/intervention/42/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "check edge case" }),
      });
      const res = await handleInterventionsAndDaemonRoute(req, "/api/intervention/42/message", deps);
      expect(res?.status).toBe(200);
      const written = readFileSync(
        join(repo, "wt-42", ".claude", "pipeline-artifacts", "human-message.txt"),
        "utf-8",
      );
      expect(written).toBe("check edge case");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
