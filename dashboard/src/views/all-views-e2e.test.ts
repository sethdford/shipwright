// Frontend E2E test: mounts real dashboard/public/index.html and exercises all 6 destinations,
// header controls, breaker pill, DX Core 4 economics, 5 DORA cards, Run Detail ProofReceipt,
// Agents + Fleet (#machines-tab-grid), Safety Audit Log, and Settings (with XSS escaping).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../core/state";
import type { FleetState } from "../types/api";

const INDEX_HTML = readFileSync(join(__dirname, "..", "..", "public", "index.html"), "utf8");

vi.mock("../core/api", () => ({
  fetchMe: vi.fn().mockResolvedValue({ username: "sethdford", role: "admin", isAdmin: true }),
  fetchDaemonConfig: vi.fn().mockResolvedValue({
    paused: false,
    config: { max_workers: 4, poll_interval: 30, patrol: { interval: 300 } },
    budget: { daily_limit: 50, spent_today: 4.4, remaining: 45.6, enabled: true },
  }),
  fetchAlerts: vi.fn().mockResolvedValue({ alerts: [] }),
  fetchQueueDetailed: vi.fn().mockResolvedValue({
    items: [{ issue: 43, triage_reason: "High priority label", complexity_estimate: "S", labels: ["security"], age_hours: 4.2 }],
  }),
  fetchPipelineDetail: vi.fn().mockResolvedValue({
    issue: 42,
    title: "Add JWT auth with ProofReceipt",
    stage: "build",
    stageHistory: [{ stage: "plan", duration_s: 90, ts: new Date().toISOString() }],
    plan: "# Plan\nImplement JWT middleware.",
    design: "# Design\nStateless HS256.",
    dod: "- [x] Tests passing",
    intake: null,
    elapsed_s: 320,
    branch: "feat/issue-42",
    prLink: "https://github.com/sethdford/shipwright/pull/87",
    teamPlan: "# Team Plan\n- topology: parallel",
    proofReceipt: {
      sizing: { tier: "medium", topology: "parallel", roles: ["backend", "tests"] },
      verification: { testsPassed: true, diffAuditPassed: true, reviewApproved: true, appProofStatus: "passed" },
      digests: { patchSha256: "a".repeat(64), testOutputSha256: "b".repeat(64), receiptSha256: "c".repeat(64) },
      mergeRisk: { probability: 0.08, verdict: "allow" },
      dora: { selfHealCycles: 0, costUsd: 1.8 },
    },
  }),
  fetchGitHubStatus: vi.fn().mockResolvedValue({ configured: false }),
  fetchLogs: vi.fn().mockResolvedValue({ content: "INFO 14 tests passed" }),
  fetchApprovalGates: vi.fn().mockResolvedValue({ enabled: false, stages: [], pending: [] }),
  fetchPipelineQuality: vi.fn().mockResolvedValue({ results: [] }),
  fetchArtifact: vi.fn().mockResolvedValue({ content: "14/14 passed" }),
  fetchMachines: vi.fn().mockResolvedValue([
    {
      name: "worker-alpha",
      host: "10.0.0.10",
      role: "worker",
      max_workers: 8,
      active_workers: 2,
      registered_at: new Date().toISOString(),
      status: "online",
      health: { daemon_running: true, heartbeat_count: 12, last_heartbeat_s_ago: 5 },
    },
  ]),
  fetchJoinTokens: vi.fn().mockResolvedValue({ tokens: [{ label: "ci-runner", used: false, created_at: new Date().toISOString() }] }),
  fetchActivity: vi.fn().mockResolvedValue({
    events: [{ ts: new Date().toISOString(), type: "pipeline.completed", issue: 40, result: "success", duration_s: 800 }],
    hasMore: false,
  }),
  fetchAuditLog: vi.fn().mockResolvedValue({
    entries: [{ ts: new Date().toISOString(), action: "daemon-control", op: "pause", actor: "sethdford" }],
  }),
  fetchQuality: vi.fn().mockResolvedValue({
    generatedAt: new Date().toISOString(),
    windowDays: 30,
    scorecard: { available: false, savedAt: null, card: null, truncated: false },
    router: { decisions: 0, runs: 0, open: 0, byMode: { shadow: 0, apply: 0 }, tiers: [], recent: [] },
    verifier: { model: { available: false, source: null, trainedAt: null, evidence: null, trusted: false, untrustedReason: null }, gate: { counts: {}, recent: [] } },
    tournament: { counts: {}, recent: [] },
    acceptance: { counts: {}, recent: [] },
    governance: { counts: {}, recent: [] },
    safety: { counts: {}, recent: [] },
    repoModel: { counts: {}, recent: [] },
    cost: { runs: 0, totalUsd: 0, reported: 0, estimated: 0, unknownSource: 0, withPr: 0, recent: [] },
  }),
  fetchMetricsHistory: vi.fn().mockResolvedValue({
    success_rate: 95,
    avg_duration_s: 420,
    throughput_per_hour: 1.5,
    total_completed: 19,
    total_failed: 1,
    stage_durations: { plan: 60, build: 240, test: 120 },
    daily_counts: [{ date: "2026-12-16", completed: 4, failed: 0 }],
    dora_grades: {
      deploy_freq: { value: 2.7, unit: "per day", grade: "Elite" },
      lead_time: { value: 0.4, unit: "hours", grade: "Elite" },
      cfr: { value: 5.0, unit: "%", grade: "High" },
      mttr: { value: 0.3, unit: "hours", grade: "Elite" },
      rework_rate: { value: 10.0, unit: "%", grade: "High" },
    },
    economics: {
      cost_per_pr: 2.2,
      first_pass_yield_pct: 90.0,
      rework_rate_pct: 10.0,
      autonomy_rate_pct: 95.0,
      total_cost_usd: 41.8,
      shipped_prs: 19,
      rework_runs: 2,
      dora_rework_grade: "High",
    },
  }),
  fetchCostBreakdown: vi.fn().mockResolvedValue({
    by_model: { sonnet: 28.4, opus: 13.4 },
    by_stage: { build: 30.0, test: 11.8 },
    by_issue: [{ issue: 42, cost: 3.4 }],
    budget: 50,
    spent: 4.4,
    cost_per_pr: 2.2,
  }),
  fetchCostTrend: vi.fn().mockResolvedValue({ points: [{ date: "2026-12-15", cost: 3.1 }, { date: "2026-12-16", cost: 4.4 }] }),
  fetchContextEfficiency: vi.fn().mockResolvedValue({
    avg_utilization: 64.5, avg_trim_ratio: 12.2, total_raw_chars: 120000, total_trimmed_chars: 105000, total_discarded_chars: 15000, trim_events: 2, total_iterations: 8,
  }),
  fetchDoraTrend: vi.fn().mockResolvedValue({
    deploy_freq: [{ x: 0, value: 2.1 }, { x: 1, value: 2.7 }],
    lead_time: [{ x: 0, value: 0.6 }, { x: 1, value: 0.4 }],
    cfr: [{ x: 0, value: 8 }, { x: 1, value: 5 }],
    mttr: [{ x: 0, value: 0.5 }, { x: 1, value: 0.3 }],
    rework_rate: [{ x: 0, value: 14 }, { x: 1, value: 10 }],
  }),
  fetchStagePerformance: vi.fn().mockResolvedValue({ stages: [{ name: "build", avg_s: 240, min_s: 120, max_s: 400, count: 10, trend_pct: -8 }] }),
  fetchBottlenecks: vi.fn().mockResolvedValue({ bottlenecks: [] }),
  fetchThroughputTrend: vi.fn().mockResolvedValue({ points: [{ date: "2026-12-15", throughput: 1.1 }, { date: "2026-12-16", throughput: 1.5 }] }),
  fetchCapacity: vi.fn().mockResolvedValue({ rate: 1.5, queue_clear_hours: 0.7 }),
  fetchPatterns: vi.fn().mockResolvedValue({ patterns: [{ pattern: "TS2339", frequency: 3, root_cause: "Interface drift", fix: "Sync types" }] }),
  fetchDecisions: vi.fn().mockResolvedValue({ decisions: [{ ts: new Date().toISOString(), action: "team.plan", outcome: "parallel", issue: 42 }] }),
  fetchPatrol: vi.fn().mockResolvedValue({ findings: [{ severity: "medium", type: "tests", description: "Flaky retry" }] }),
  fetchHeatmap: vi.fn().mockResolvedValue({ heatmap: { test: { "2026-12-16": 1 } } }),
  fetchGlobalLearnings: vi.fn().mockResolvedValue({ learnings: [{ category: "testing", content: "Run check" }] }),
  fetchTeam: vi.fn().mockResolvedValue({
    total_online: 1, total_active_pipelines: 1, total_queued: 1,
    developers: [{ developer_id: "seth", machine_name: "mbp", daemon_running: true, active_jobs: [{ issue: 42, stage: "build" }], queued: [43], _presence: "online" }],
  }),
  fetchTeamActivity: vi.fn().mockResolvedValue([{ ts: new Date().toISOString(), type: "daemon.<img src=x onerror=alert(1)>", from_developer: "seth" }]),
  fetchLinearStatus: vi.fn().mockResolvedValue({ configured: true, workspace: "shipwright-hq", team_id: "ENG", github_connected: true }),
  createTeamInvite: vi.fn().mockResolvedValue({ token: "tok-123", command: "shipwright connect join --url http://127.0.0.1:8767", expires_hours: 72 }),
}));

function sampleFleetState(): FleetState {
  return {
    timestamp: new Date().toISOString(),
    daemon: { running: true, paused: false, pid: 12345, uptime_s: 7200, maxParallel: 4, pollInterval: 30 },
    pipelines: [
      { issue: 42, title: "Add JWT auth with ProofReceipt", stage: "build", stagesDone: ["intake", "plan"], elapsed_s: 320, worktree: "daemon-issue-42", iteration: 2, maxIterations: 10, linesWritten: 240, testsPassing: true },
    ],
    queue: [{ issue: 43, title: "Harden webhook SSRF", score: 82 }],
    events: [{ ts: new Date().toISOString(), type: "pipeline.completed", issue: 40, result: "success", duration_s: 420 }],
    scale: { cpuCores: 8, maxByCpu: 4, maxByMem: 4, availMemGb: 16 },
    metrics: { cpuCores: 8, completed: 19, failed: 1 },
    agents: [],
    machines: [{ name: "worker-alpha", host: "10.0.0.10", role: "worker", max_workers: 8, active_workers: 2, registered_at: new Date().toISOString(), status: "online", health: { daemon_running: true, heartbeat_count: 12, last_heartbeat_s_ago: 5 } }],
    cost: { today_spent: 4.4, daily_budget: 50, pct_used: 8.8 },
    dora: {
      deploy_freq: { value: 2.7, unit: "per day", grade: "Elite" },
      lead_time: { value: 0.4, unit: "hours", grade: "Elite" },
      cfr: { value: 5.0, unit: "%", grade: "High" },
      mttr: { value: 0.3, unit: "hours", grade: "Elite" },
      rework_rate: { value: 10.0, unit: "%", grade: "High" },
    },
    breaker: { state: "closed", failures: 1, window: 8, paused: false },
    economics: { cost_per_pr: 2.2, first_pass_yield_pct: 90.0, rework_rate_pct: 10.0, autonomy_rate_pct: 95.0, total_cost_usd: 41.8, shipped_prs: 19, rework_runs: 2, dora_rework_grade: "High" },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 30));

describe("Dashboard All-Views & Menus Frontend E2E", () => {
  beforeEach(() => {
    const bodyMatch = INDEX_HTML.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    document.body.innerHTML = (bodyMatch ? bodyMatch[1] : "").replace(/<script[\s\S]*?<\/script>/gi, "");
    store.update({ firstRender: false, connected: true, fleetState: null, insightsCache: null, metricsCache: null });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("renders all 6 destinations, live breaker pill, 5 DORA metrics, DX Core 4 economics, ProofReceipt, Fleet grid, Safety audit log, and XSS-safe Settings", async () => {
    const { setupHeader } = await import("../components/header");
    const { overviewView } = await import("./overview");
    const { pipelinesView, fetchPipelineDetail } = await import("./pipelines");
    const { agentsView } = await import("./agents");
    const { machinesView } = await import("./machines");
    const { activityView } = await import("./activity");
    const { metricsView } = await import("./metrics");
    const { insightsView } = await import("./insights");
    const { teamView } = await import("./team");

    setupHeader();
    const state = sampleFleetState();
    store.set("fleetState", state);
    await flush();

    // Header: live breaker pill & daemon running pill
    expect(document.getElementById("breaker-pill")?.textContent).toContain("Breaker: closed");
    expect(document.getElementById("daemon-status-badge")?.textContent).toContain("Daemon running");

    // 1. Triage
    overviewView.init();
    overviewView.render(state);
    await flush();
    expect(document.getElementById("stat-status")?.textContent).toContain("Running · PID 12345");
    expect(document.getElementById("factory-economics-strip")?.textContent).toContain("Cost / Shipped PR");
    expect(document.getElementById("factory-economics-strip")?.textContent).toContain("$2.20");
    expect(document.getElementById("factory-economics-strip")?.textContent).toContain("Rework Rate (DORA 5)");

    // 2. Runs + ProofReceipt detail
    pipelinesView.init();
    pipelinesView.render(state);
    fetchPipelineDetail(42);
    await flush();
    const detailBody = document.getElementById("detail-panel-body")?.textContent || "";
    expect(detailBody).toContain("SHA-256 Proof Receipt");
    expect(detailBody).toContain("parallel");
    expect(detailBody).toContain("allow");

    // 3. Agents + Fleet (#machines-tab-grid!)
    agentsView.init();
    agentsView.render(state);
    machinesView.init();
    await flush();
    expect(document.getElementById("agents-grid")?.textContent).toContain("#42");
    expect(document.getElementById("machines-tab-grid")?.textContent).toContain("worker-alpha");
    expect(document.getElementById("join-tokens-list")?.textContent).toContain("ci-runner");

    // 4. Safety + Operator Audit Log
    activityView.init();
    await flush();
    expect(document.getElementById("safety-audit-log")?.textContent).toContain("daemon-control");

    // 5. Cost & DORA (5 metrics + DX Core 4 + Insights)
    metricsView.init();
    insightsView.init();
    await flush();
    const doraText = document.getElementById("dora-grades-container")?.textContent || "";
    expect(doraText).toContain("Deploy Frequency");
    expect(doraText).toContain("Rework Rate");
    expect(document.getElementById("factory-economics-card")?.textContent).toContain("90.0%");
    expect(document.getElementById("cost-breakdown-container")?.textContent).toContain("$28.40");
    expect(document.getElementById("stage-performance-container")?.textContent).toContain("build");
    expect(document.getElementById("capacity-forecast-container")?.textContent).toContain("0.7 hours");
    expect(document.getElementById("panel-insights")?.textContent).toContain("Interface drift");

    // 6. Settings (XSS escaped + real GitHub/Linear + 72h invite)
    teamView.init();
    await flush();
    const teamActHtml = document.getElementById("team-activity")?.innerHTML || "";
    expect(teamActHtml).not.toContain("<img src=x");
    expect(teamActHtml).toContain("&lt;img");
    expect(document.getElementById("integrations-status")?.textContent).toContain("shipwright-hq");

    teamView.destroy();
    expect(document.body.textContent).not.toContain("NaN");
  });
});
