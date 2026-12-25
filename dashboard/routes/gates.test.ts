import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleGatesAndDaemonRoute } from "./gates.js";
import { handleMemoryAndPatrolRoute } from "./memory.js";
import { handleTelemetryRoute } from "./telemetry.js";

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), "sw-routes-test-"));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) {
    const d = dirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("a person's answer to a run that waits", () => {
  const WAITING = { issue: 7, title: "Add dates", stage: "merge", requested_at: "2026-12-25T10:00:00Z" };
  const ask = async (path: string, body: object | null, answerRun = vi.fn(async () => {})) => {
    const appendAuditLog = vi.fn();
    const req = new Request(`http://localhost${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined);
    const res = await handleGatesAndDaemonRoute(req, path, {
      ...{ home: makeTmp(), budgetFile: "", readFileOr: (_: string, fb: string) => fb, findWorktreeBase: () => null },
      ...{ auditActor: () => "tester", appendAuditLog, getCostInfo: () => ({ today_spent: 0 }), triggerDaemonPatrol: () => {} },
      ...{ answerRun, waitingRuns: () => [WAITING] },
    });
    return { status: res?.status, body: await res?.json(), answerRun, appendAuditLog };
  };

  it("shows the runs that wait now", async () => {
    expect((await ask("/api/approval-gates", null)).body).toMatchObject({ pending: [WAITING] });
  });

  it("reaches the run, with the stage or the reason", async () => {
    const yes = await ask("/api/approval-gates/7/approve", { stage: "merge" });
    expect(yes.answerRun).toHaveBeenCalledWith("approve", 7, "merge");
    expect(yes.appendAuditLog).toHaveBeenCalledWith("approval", { issue: 7, stage: "merge", approver: "tester" });
    const no = await ask("/api/approval-gates/7/reject", { stage: "merge", reason: "too big" });
    expect(no.answerRun).toHaveBeenCalledWith("reject", 7, "too big");
  });

  it("says so when the run does not wait there, and logs no approval", async () => {
    const answerRun = vi.fn(async () => Promise.reject(new Error("waits at plan, not at merge")));
    const { status, body, appendAuditLog } = await ask("/api/approval-gates/7/approve", { stage: "merge" }, answerRun);
    expect(status).toBe(409);
    expect(body).toEqual({ error: "waits at plan, not at merge" });
    expect(appendAuditLog).not.toHaveBeenCalled();
  });
});

describe("extracted dashboard route modules", () => {
  it("handles quality-gates GET/POST and approval-gates GET", async () => {
    const home = makeTmp();
    const deps = {
      home,
      budgetFile: join(home, "budget.json"),
      readFileOr: (p: string, fb: string) => { try { return readFileSync(p, "utf-8"); } catch { return fb; } },
      findWorktreeBase: () => null,
      auditActor: () => "tester",
      appendAuditLog: () => {},
      getCostInfo: () => ({ today_spent: 0 }),
      triggerDaemonPatrol: () => {},
      answerRun: async () => {},
      waitingRuns: () => [],
    };
    const getRes = await handleGatesAndDaemonRoute(new Request("http://localhost/api/quality-gates"), "/api/quality-gates", deps);
    expect(getRes?.status).toBe(200);
    const body = (await getRes?.json()) as { rules: unknown[] };
    expect(body.rules.length).toBe(3);

    const postRes = await handleGatesAndDaemonRoute(
      new Request("http://localhost/api/quality-gates", {
        method: "POST",
        body: JSON.stringify({ enabled: true, rules: [] }),
      }),
      "/api/quality-gates",
      deps,
    );
    expect(postRes?.status).toBe(200);
  });

  it("handles telemetry and memory routes cleanly", async () => {
    const home = makeTmp();
    const telRes = handleTelemetryRoute("/api/db/health", new URL("http://localhost/api/db/health"), {
      readEvents: () => [],
      readDaemonState: () => null,
      getCostInfo: () => ({ daily_budget: 50, today_spent: 0 }),
      modelPricing: { sonnet: { input: 3, output: 15 } },
      calculateDoraGrades: () => ({} as never),
      dbQueryEvents: () => [],
      dbQueryJobs: () => [],
      dbQueryCostsToday: () => ({}),
      dbQueryHeartbeats: () => [],
      getDb: () => null,
    });
    expect(telRes?.status).toBe(200);
    expect(((await telRes?.json()) as { available?: boolean } | undefined)?.available).toBe(false);

    const memRes = handleMemoryAndPatrolRoute("/api/memory/patterns", {
      memoryDir: home,
      readMemoryFiles: () => [{ pattern: "timeout", root_cause: "slow CI", fix: "retry" }],
      readEvents: () => [],
      memory: () => null,
    });
    expect(memRes?.status).toBe(200);
    expect(((await memRes?.json()) as { patterns?: unknown[] } | undefined)?.patterns).toHaveLength(1);
  });
});
