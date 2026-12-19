import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
    });
    expect(memRes?.status).toBe(200);
    expect(((await memRes?.json()) as { patterns?: unknown[] } | undefined)?.patterns).toHaveLength(1);
  });
});
