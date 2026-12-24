// @vitest-environment node
// Full-stack E2E verification of dashboard/server.ts against an isolated temp HOME
// seeded with real SQLite durability.db, daemon-state.json, proof-receipt.json,
// team-plan.md, merge-risk.json, memory patterns, machines, budget, and logs.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const home = mkdtempSync(join(tmpdir(), "sw-dash-e2e-"));
const repoDir = join(home, "repo");
let serverProc: ChildProcess | null = null;
let baseUrl = "";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

function seedFixtureHome(): void {
  const swDir = join(home, ".shipwright");
  const logsDir = join(swDir, "logs");
  const memRepoDir = join(swDir, "memory", "shipwright");
  const wtArtifacts = join(repoDir, ".worktrees", "daemon-issue-42", ".claude", "pipeline-artifacts");
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(memRepoDir, { recursive: true });
  mkdirSync(wtArtifacts, { recursive: true });

  const now = Math.floor(Date.now() / 1000);
  const nowIso = new Date(now * 1000).toISOString();

  // Seed durability.db with real SQLite journal_entries (daemon:events) via bun
  const seedScript = `
    import { Database } from "bun:sqlite";
    const db = new Database(${JSON.stringify(join(swDir, "durability.db"))});
    db.exec("CREATE TABLE IF NOT EXISTS journal_entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, type TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL)");
    const ins = db.query("INSERT INTO journal_entries (run_id, type, at, data) VALUES (?, ?, ?, ?)");
    const now = ${now};
    const iso = (s) => new Date(s * 1000).toISOString();
    const events = [
      ["pipeline.started", now - 3600, { issue: 40, ts_epoch: now - 3600 }],
      ["stage.completed", now - 3000, { issue: 40, stage: "build", duration_s: 210, cost_usd: 1.4, ts_epoch: now - 3000 }],
      ["cost.record", now - 2900, { issue: 40, stage: "build", model: "sonnet", cost_usd: 1.4, ts_epoch: now - 2900 }],
      ["pipeline.completed", now - 2800, { issue: 40, result: "success", duration_s: 800, self_heal_cycles: 0, cost_usd: 1.4, ts_epoch: now - 2800 }],
      ["pipeline.started", now - 2400, { issue: 41, ts_epoch: now - 2400 }],
      ["pipeline.self_heal", now - 2000, { issue: 41, stage: "test", ts_epoch: now - 2000 }],
      ["stage.failed", now - 2000, { issue: 41, stage: "test", ts_epoch: now - 2000 }],
      ["cost.record", now - 1800, { issue: 41, stage: "test", model: "opus", cost_usd: 2.6, ts_epoch: now - 1800 }],
      ["pipeline.completed", now - 1600, { issue: 41, result: "success", duration_s: 800, self_heal_cycles: 1, cost_usd: 2.6, ts_epoch: now - 1600 }],
      ["daemon.triage", now - 600, { issue: 43, score: 82, priority: 25, complexity: 18, dependency: 10, age: 12, ts_epoch: now - 600 }],
      ["loop.context_efficiency", now - 500, { issue: 42, budget_utilization: 64.5, trim_ratio: 12.2, raw_prompt_chars: 120000, trimmed_prompt_chars: 105000, ts_epoch: now - 500 }],
      ["patrol.finding", now - 400, { severity: "medium", category: "tests", description: "Flaky retry spec", file: "src/retry.test.ts", ts_epoch: now - 400 }],
      ["pipeline.started", now - 300, { issue: 42, ts_epoch: now - 300 }],
      ["stage.completed", now - 120, { issue: 42, stage: "plan", duration_s: 90, cost_usd: 0.4, ts_epoch: now - 120 }],
      ["cost.record", now - 119, { issue: 42, stage: "plan", model: "haiku", cost_usd: 0.4, ts_epoch: now - 119 }],
    ];
    for (const [type, ep, data] of events) {
      ins.run("daemon:events", type, iso(ep), JSON.stringify(data));
    }
    db.close();
  `;
  execFileSync("bun", ["-e", seedScript]);

  writeFileSync(
    join(swDir, "daemon-state.json"),
    JSON.stringify({
      pid: process.pid,
      started_at: new Date((now - 7200) * 1000).toISOString(),
      max_parallel: 4,
      poll_interval: 30,
      active_jobs: [
        {
          issue: 42,
          title: "Add JWT auth with ProofReceipt",
          stage: "build",
          started_epoch: now - 300,
          repo: repoDir,
        },
      ],
      queued: [{ issue: 43, title: "Harden webhook SSRF", score: 82 }],
    }),
  );
  writeFileSync(join(swDir, "budget.json"), JSON.stringify({ daily_budget_usd: 50, enabled: true }));
  writeFileSync(
    join(swDir, "costs.json"),
    JSON.stringify({ entries: [{ ts: nowIso, ts_epoch: now - 100, cost_usd: 4.4, issue: 40, stage: "build", model: "sonnet" }] }),
  );
  writeFileSync(
    join(swDir, "machines.json"),
    JSON.stringify({ machines: [{ name: "worker-alpha", host: "10.0.0.10", role: "worker", max_workers: 8 }] }),
  );
  writeFileSync(
    join(memRepoDir, "failures.json"),
    JSON.stringify([{ pattern: "TS2339 missing prop", root_cause: "Interface drift", fix: "Regenerate types" }]),
  );
  writeFileSync(
    join(memRepoDir, "decisions.json"),
    JSON.stringify([{ ts: nowIso, action: "team.plan", outcome: "parallel topology", issue: 42 }]),
  );
  writeFileSync(join(swDir, "memory", "global.json"), JSON.stringify({ learnings: [{ category: "testing", content: "Run bun run check" }] }));
  writeFileSync(join(logsDir, "issue-42.log"), "INFO starting build\nINFO 14 tests passed\n");

  writeFileSync(join(wtArtifacts, "plan.md"), "# Plan for #42\nAdd JWT auth middleware.");
  writeFileSync(join(wtArtifacts, "team-plan.md"), "# Team Plan\n- topology: parallel\n- roles: backend, tests");
  writeFileSync(join(wtArtifacts, "test-results.json"), JSON.stringify({ passing: 14, total: 14, coverage: 92 }));
  writeFileSync(join(wtArtifacts, "merge-risk.json"), JSON.stringify({ probability: 0.08, verdict: "allow", model: "logistic-v2" }));
  writeFileSync(
    join(wtArtifacts, "proof-receipt.json"),
    JSON.stringify({
      schema: 1,
      runId: "run-42",
      issueNumber: "42",
      sizing: { tier: "medium", topology: "parallel", roles: ["backend", "tests"], attempts: 1 },
      verification: { testsPassed: true, diffAuditPassed: true, reviewApproved: true, appProofStatus: "passed" },
      digests: { patchSha256: "a".repeat(64), testOutputSha256: "b".repeat(64), receiptSha256: "c".repeat(64) },
      mergeRisk: { probability: 0.08, verdict: "allow" },
      dora: { selfHealCycles: 0, costUsd: 1.8 },
    }),
  );
}

beforeAll(async () => {
  const repoRoot = join(__dirname, "..", "..");
  if (!existsSync(join(repoRoot, "dashboard", "public", "dist", "main.js"))) {
    execFileSync("bun", ["run", "dashboard:prod"], { cwd: repoRoot });
  }
  seedFixtureHome();
  const port = await freePort();
  serverProc = spawn("bun", [join(__dirname, "..", "server.ts")], {
    env: { PATH: process.env.PATH, HOME: home, SHIPWRIGHT_DASHBOARD_PORT: String(port) },
    stdio: "ignore",
  });
  baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${baseUrl}/api/health`)).ok) return;
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dashboard server failed to start");
}, 20000);

afterAll(() => {
  try {
    if (serverProc?.pid) process.kill(serverProc.pid, "SIGKILL");
  } catch { /* gone */ }
  rmSync(home, { recursive: true, force: true });
});

type JsonObj = Record<string, unknown>;
async function getJson<T = JsonObj>(url: string, init?: RequestInit): Promise<T> {
  return (await (await fetch(url, init)).json()) as T;
}

describe("Dashboard full-stack API E2E", () => {
  it("merges durability.db, checks real PID liveness, computes 5 DORA metrics, breaker, and DX Core 4 economics", async () => {
    const state = await getJson<{
      daemon: { running: boolean; pid: number };
      breaker: { state: string };
      dora: { rework_rate?: { value: number } };
      economics: { shipped_prs: number; first_pass_yield_pct: number; cost_per_pr: number };
      cost: { total_spent: number };
      pipelines: Array<{ cost: number }>;
    }>(`${baseUrl}/api/status`);
    expect(state.daemon.running).toBe(true);
    expect(state.daemon.pid).toBe(process.pid);
    expect(state.breaker.state).toBe("closed");
    expect(state.dora.rework_rate).toBeDefined();
    expect(state.dora.rework_rate?.value).toBe(50);
    expect(state.economics.shipped_prs).toBe(2);
    expect(state.economics.first_pass_yield_pct).toBe(50);
    expect(state.economics.cost_per_pr).toBeGreaterThan(0);

    const breaker = await getJson<{ state: string }>(`${baseUrl}/api/breaker`);
    expect(breaker.state).toBe("closed");

    expect(state.cost.total_spent).toBeGreaterThanOrEqual(4.4);
    expect(state.pipelines[0]?.cost).toBe(0.4);
    const pred = await getJson<{ estimated_cost: number; eta_s: number; success_probability: number }>(
      `${baseUrl}/api/predictions/42`,
    );
    expect(pred.estimated_cost).toBeGreaterThan(0.4);
    expect(pred.eta_s).toBeGreaterThanOrEqual(0);
    expect(pred.success_probability).toBeGreaterThan(0);
  });

  it("returns UI-compatible contracts for costs, metrics, DORA trend, stage perf, capacity, queue, and memory", async () => {
    const breakdown = await getJson<{
      by_model: Record<string, number>;
      by_stage: Record<string, number>;
      by_issue: unknown[];
      budget: number;
      cost_per_pr: number;
    }>(`${baseUrl}/api/costs/breakdown?period=7`);
    expect(breakdown.by_model.sonnet).toBe(1.4);
    expect(breakdown.by_stage.build).toBe(1.4);
    expect(Array.isArray(breakdown.by_issue)).toBe(true);
    expect(breakdown.budget).toBe(50);
    expect(breakdown.cost_per_pr).toBeGreaterThan(0);

    const costTrend = await getJson<{ points: unknown[] }>(`${baseUrl}/api/costs/trend?period=7`);
    expect(Array.isArray(costTrend.points)).toBe(true);

    const doraTrend = await getJson<{ deploy_freq: unknown[]; rework_rate: unknown[] }>(
      `${baseUrl}/api/metrics/dora-trend?period=28`,
    );
    expect(Array.isArray(doraTrend.deploy_freq)).toBe(true);
    expect(Array.isArray(doraTrend.rework_rate)).toBe(true);

    const stagePerf = await getJson<{ stages: Array<{ avg_s: number; trend_pct: number }> }>(
      `${baseUrl}/api/metrics/stage-performance?period=7`,
    );
    expect(stagePerf.stages[0]?.avg_s).toBeGreaterThan(0);
    expect(typeof stagePerf.stages[0]?.trend_pct).toBe("number");

    const tp = await getJson<{ points: unknown[] }>(`${baseUrl}/api/metrics/throughput-trend?period=7`);
    expect(Array.isArray(tp.points)).toBe(true);

    const cap = await getJson<{ rate: number; queue_clear_hours: number }>(`${baseUrl}/api/metrics/capacity`);
    expect(typeof cap.rate).toBe("number");
    expect(typeof cap.queue_clear_hours).toBe("number");

    const queue = await getJson<{ queue: Array<{ triage_reason: string; complexity_estimate: string }> }>(
      `${baseUrl}/api/queue/detailed`,
    );
    expect(queue.queue[0]?.triage_reason).toContain("High priority");
    expect(queue.queue[0]?.complexity_estimate).toBe("S");

    const patterns = await getJson<{ patterns: Array<{ root_cause: string }> }>(`${baseUrl}/api/memory/patterns`);
    expect(patterns.patterns[0]?.root_cause).toBe("Interface drift");
  });

  it("serves 2026 proof artifacts (proofReceipt, teamPlan, mergeRisk), tests, and logs", async () => {
    const detail = await getJson<{
      proofReceipt: { digests: { receiptSha256: string } };
      teamPlan: string;
      mergeRisk: { verdict: string };
    }>(`${baseUrl}/api/pipeline/42`);
    expect(detail.proofReceipt.digests.receiptSha256).toBe("c".repeat(64));
    expect(detail.teamPlan).toContain("topology: parallel");
    expect(detail.mergeRisk.verdict).toBe("allow");

    const testsArt = await getJson<{ content: string }>(`${baseUrl}/api/artifacts/42/tests`);
    expect(testsArt.content).toContain('"passing":14');

    const logsArt = await getJson<{ content: string }>(`${baseUrl}/api/artifacts/42/logs`);
    expect(logsArt.content).toContain("14 tests passed");
  });

  it("handles join tokens, pause/resume with audit log, team invite TTL, team activity, and webhook SSRF rejection", async () => {
    const jsonHeaders = { "Content-Type": "application/json" };
    const created = await fetch(`${baseUrl}/api/join-token`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ label: "ci-runner", max_workers: 4 }),
    });
    expect(created.ok).toBe(true);
    const listed = await getJson<{ tokens: unknown[] }>(`${baseUrl}/api/join-token`);
    expect(Array.isArray(listed.tokens)).toBe(true);
    expect(listed.tokens.length).toBeGreaterThan(0);

    // CSRF guard rejects non-JSON POST
    expect((await fetch(`${baseUrl}/api/daemon/pause`, { method: "POST" })).status).toBe(415);

    const pauseRes = await fetch(`${baseUrl}/api/daemon/pause`, { method: "POST", headers: jsonHeaders });
    expect(pauseRes.ok).toBe(true);
    const pausedBreaker = await getJson<{ state: string }>(`${baseUrl}/api/breaker`);
    expect(pausedBreaker.state).toBe("paused");
    const cfg = await getJson<{ paused: boolean; budget: { daily_limit: number } }>(
      `${baseUrl}/api/daemon/config`,
    );
    expect(cfg.paused).toBe(true);
    expect(cfg.budget.daily_limit).toBe(50);

    const resumeRes = await fetch(`${baseUrl}/api/daemon/resume`, { method: "POST", headers: jsonHeaders });
    expect(resumeRes.ok).toBe(true);
    const resumedBreaker = await getJson<{ state: string }>(`${baseUrl}/api/breaker`);
    expect(resumedBreaker.state).toBe("closed");

    const audit = await getJson<{ entries: Array<{ action: string }> }>(`${baseUrl}/api/audit-log`);
    expect(audit.entries.some((e) => e.action === "daemon-control")).toBe(true);

    const invite = await getJson<{ expires_hours: number }>(`${baseUrl}/api/team/invite`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ expires_hours: 72 }),
    });
    expect(invite.expires_hours).toBe(72);

    const teamAct = await getJson<{ events: unknown[] }>(`${baseUrl}/api/team/activity`);
    expect(Array.isArray(teamAct.events)).toBe(true);

    const ssrfRes = await fetch(`${baseUrl}/api/notifications/webhook`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ url: "http://127.0.0.1:8080/internal" }),
    });
    expect(ssrfRes.status).toBe(400);

    const okHook = await fetch(`${baseUrl}/api/notifications/webhook`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ url: "https://hooks.example.com/shipwright" }),
    });
    expect(okHook.ok).toBe(true);
  });

  it("serves static bundle assets and streams live FleetState over WebSocket /ws", async () => {
    const html = await (await fetch(`${baseUrl}/`)).text();
    expect(html).toContain("factory-economics-strip");
    expect((await fetch(`${baseUrl}/dist/main.js`)).ok).toBe(true);
    expect((await fetch(`${baseUrl}/styles.css`)).ok).toBe(true);

    const wsUrl = `${baseUrl.replace("http://", "ws://")}/ws`;
    type WsFleetMsg = {
      daemon: { running: boolean };
      breaker: { state: string };
      economics: { shipped_prs: number };
    };
    const msg = await new Promise<WsFleetMsg>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => { ws.close(); reject(new Error("WS timeout")); }, 5000);
      ws.onmessage = (ev) => {
        clearTimeout(timer);
        ws.close();
        resolve(JSON.parse(String(ev.data)) as WsFleetMsg);
      };
      ws.onerror = (err) => { clearTimeout(timer); reject(err); };
    });
    expect(msg.daemon.running).toBe(true);
    expect(msg.breaker.state).toBe("closed");
    expect(msg.economics.shipped_prs).toBe(2);
  });
});
