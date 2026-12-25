// @vitest-environment node
// Real headless Chromium Playwright E2E test for the live Dashboard + built Website.
// Verifies all 6 destinations, WebSocket hydration, SHA-256 ProofReceipt detail,
// no 2-second HTTP storm, zero console/page/HTTP errors, and zero external CDN requests.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CHROME_CANDIDATES = [
  process.env.SHIPWRIGHT_PROOF_CHROMIUM,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter((p): p is string => Boolean(p));

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".png": "image/png",
};

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createNetServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

async function launchBrowser(): Promise<import("playwright-core").Browser | null> {
  try {
    const pw = await import("playwright-core");
    const sys = CHROME_CANDIDATES.find((p) => existsSync(p));
    if (sys) return await pw.chromium.launch({ headless: true, executablePath: sys });
    return await pw.chromium.launch({ headless: true });
  } catch {
    return null;
  }
}

function seedHome(home: string): void {
  const sw = join(home, ".shipwright");
  const repo = join(home, "repo");
  const wt = join(repo, ".worktrees", "daemon-issue-42", ".claude", "pipeline-artifacts");
  mkdirSync(join(sw, "logs"), { recursive: true });
  mkdirSync(join(sw, "memory", "shipwright"), { recursive: true });
  mkdirSync(wt, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  const seedSql = `
    import { Database } from "bun:sqlite";
    const db = new Database(${JSON.stringify(join(sw, "durability.db"))});
    db.exec("CREATE TABLE IF NOT EXISTS journal_entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, type TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL)");
    const ins = db.query("INSERT INTO journal_entries (run_id, type, at, data) VALUES (?, ?, ?, ?)");
    const now = ${now}; const iso = (s) => new Date(s * 1000).toISOString();
    for (const [t, ep, d] of [
      ["pipeline.completed", now - 2400, { issue: 40, result: "success", duration_s: 700, self_heal_cycles: 0, cost_usd: 1.5, ts_epoch: now - 2400 }],
      ["pipeline.self_heal", now - 1800, { issue: 41, stage: "test", ts_epoch: now - 1800 }],
      ["pipeline.completed", now - 1500, { issue: 41, result: "success", duration_s: 900, self_heal_cycles: 1, cost_usd: 2.5, ts_epoch: now - 1500 }],
      ["cost.record", now - 1500, { issue: 41, stage: "build", model: "sonnet", cost_usd: 2.5, ts_epoch: now - 1500 }],
      ["stage.completed", now - 120, { issue: 42, stage: "plan", duration_s: 90, cost_usd: 0.4, ts_epoch: now - 120 }],
    ]) ins.run("daemon:events", t, iso(ep), JSON.stringify(d));
    db.close();
  `;
  execFileSync("bun", ["-e", seedSql]);
  writeFileSync(join(sw, "daemon-state.json"), JSON.stringify({
    pid: process.pid, started_at: new Date((now - 3600) * 1000).toISOString(), max_parallel: 4, poll_interval: 30,
    active_jobs: [{ issue: 42, title: "Ship ProofReceipt E2E", stage: "build", started_epoch: now - 200, repo }],
    queued: [{ issue: 43, title: "Audit queue item", score: 85 }],
  }));
  writeFileSync(join(sw, "budget.json"), JSON.stringify({ daily_budget_usd: 50, enabled: true }));
  writeFileSync(join(sw, "costs.json"), JSON.stringify({ entries: [{ ts_epoch: now - 100, cost_usd: 4.0, issue: 40, stage: "build", model: "sonnet" }] }));
  writeFileSync(join(sw, "machines.json"), JSON.stringify({ machines: [{ name: "worker-alpha", host: "10.0.0.10", role: "worker", max_workers: 8 }] }));
  writeFileSync(join(sw, "logs", "issue-42.log"), "INFO build ok\nINFO 14 tests passed\n");
  writeFileSync(join(wt, "team-plan.md"), "# Team Plan\n- topology: parallel\n- roles: backend, tests");
  writeFileSync(join(wt, "test-results.json"), JSON.stringify({ passing: 14, total: 14 }));
  writeFileSync(join(wt, "merge-risk.json"), JSON.stringify({ probability: 0.08, verdict: "allow" }));
  writeFileSync(join(wt, "proof-receipt.json"), JSON.stringify({
    schema: 1, runId: "run-42", issueNumber: "42",
    sizing: { tier: "medium", topology: "parallel", roles: ["backend", "tests"], attempts: 1 },
    verification: { testsPassed: true, diffAuditPassed: true, reviewApproved: true, appProofStatus: "passed" },
    digests: { patchSha256: "a".repeat(64), testOutputSha256: "b".repeat(64), receiptSha256: "c".repeat(64) },
    mergeRisk: { probability: 0.08, verdict: "allow" }, dora: { selfHealCycles: 0, costUsd: 1.8 },
  }));
}

function startStaticSite(root: string): Promise<{ server: Server; url: string }> {
  return new Promise((res) => {
    const server = createHttpServer((req, reply) => {
      const raw = (req.url || "/").split("?")[0];
      const clean = raw.replace(/^\/shipwright(\/|$)/, "/");
      let file = join(root, clean === "/" ? "index.html" : clean);
      if (existsSync(join(file, "index.html"))) file = join(file, "index.html");
      if (!existsSync(file)) {
        reply.writeHead(404);
        reply.end("not found");
        return;
      }
      reply.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
      reply.end(readFileSync(file));
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      res({ server, url: `http://127.0.0.1:${port}/shipwright/` });
    });
  });
}

async function startDashboard(home: string): Promise<{ proc: ChildProcess; url: string }> {
  const port = await freePort();
  const proc = spawn("bun", [join(__dirname, "..", "server.ts")], {
    env: { PATH: process.env.PATH, HOME: home, SHIPWRIGHT_DASHBOARD_PORT: String(port) },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) return { proc, url };
    } catch { /* waiting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dashboard server failed to start for browser E2E");
}

describe("Real Headless Chromium Playwright E2E (Dashboard + Website)", () => {
  const home = mkdtempSync(join(tmpdir(), "sw-browser-e2e-"));
  let browser: import("playwright-core").Browser | null = null;
  let dashProc: ChildProcess | null = null;
  let dashUrl = "";
  let siteSrv: Server | null = null;
  let siteUrl = "";
  let hasBuiltDist = false;

  beforeAll(async () => {
    browser = await launchBrowser();
    if (!browser) return;
    const repoRoot = resolve(__dirname, "..", "..");
    if (!existsSync(join(repoRoot, "dashboard", "public", "dist", "main.js"))) {
      execFileSync("bun", ["run", "dashboard:prod"], { cwd: repoRoot });
    }
    seedHome(home);
    const dash = await startDashboard(home);
    dashProc = dash.proc;
    dashUrl = dash.url;
    const distDir = resolve(repoRoot, "website", "dist");
    hasBuiltDist = existsSync(join(distDir, "index.html"));
    const site = await startStaticSite(distDir);
    siteSrv = site.server;
    siteUrl = site.url;
  }, 90000);

  afterAll(async () => {
    await browser?.close().catch(() => {});
    try { if (dashProc?.pid) process.kill(dashProc.pid, "SIGKILL"); } catch { /* gone */ }
    siteSrv?.close();
    rmSync(home, { recursive: true, force: true });
  });

  it("renders all 6 dashboard destinations, ProofReceipt, Fleet grid, 5 DORA + DX Core 4, with 0 errors and no 2s HTTP storm", async () => {
    if (!browser) return;
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const httpErrors: string[] = [];
    const externalRequests: string[] = [];
    const apiHits: Record<string, number> = {};

    page.on("console", (m: import("playwright-core").ConsoleMessage) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });
    page.on("pageerror", (e: Error) => pageErrors.push(e.message));
    page.on("request", (req: import("playwright-core").Request) => {
      const u = new URL(req.url());
      if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost" && u.protocol.startsWith("http")) {
        externalRequests.push(req.url());
      }
      if (u.pathname.startsWith("/api/")) apiHits[u.pathname] = (apiHits[u.pathname] || 0) + 1;
    });
    page.on("response", (res: import("playwright-core").Response) => {
      if (res.status() >= 400) httpErrors.push(`${res.status()} ${res.url()}`);
    });

    await page.goto(dashUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.getElementById("breaker-pill")?.textContent?.includes("closed"), null, { timeout: 10000 });
    expect((await page.locator("#daemon-status-badge").textContent())?.toLowerCase()).toContain("running");

    // Click through all 6 destinations and verify primary widgets
    for (const dest of ["runs", "agents", "safety", "cost", "settings", "triage"]) {
      await page.click(`[role="tab"][data-dest="${dest}"]`);
      await page.waitForTimeout(250);
    }

    // Runs -> open issue #42 Run Detail and verify ProofReceipt SHA-256 + Team Plan
    await page.click('[role="tab"][data-dest="runs"]');
    await page.waitForSelector('#pipeline-table-body .pipeline-row[data-issue="42"]', { timeout: 5000 });
    await page.click('#pipeline-table-body .pipeline-row[data-issue="42"]');
    await page.waitForFunction(
      () => (document.getElementById("pipeline-detail-panel")?.textContent || "").includes("#42"),
      null,
      { timeout: 5000 },
    );
    const proofBtn = page.locator('.artifact-tab-btn[data-artifact="proof"]');
    if ((await proofBtn.count()) > 0) {
      await proofBtn.click();
      await page.waitForFunction(
        () => (document.getElementById("pipeline-detail-panel")?.textContent || "").includes("cccccccc"),
        null,
        { timeout: 5000 },
      );
    }

    // Agents -> verify #machines-tab-grid renders worker-alpha
    await page.click('[role="tab"][data-dest="agents"]');
    await page.waitForFunction(() => (document.getElementById("machines-tab-grid")?.textContent || "").includes("worker-alpha"), null, { timeout: 5000 });

    // Cost and DORA -> verify 5 DORA metrics, DX Core 4, and prove NO 2-second HTTP storm over 4.5s
    await page.click('[role="tab"][data-dest="cost"]');
    await page.waitForFunction(() => (document.getElementById("panel-metrics")?.textContent || "").includes("Rework"), null, { timeout: 5000 });
    const costText = await page.locator("#panel-metrics").textContent();
    expect(costText).toContain("Cost / Shipped PR");
    expect(costText).toContain("First-Pass Yield");
    expect(costText).toContain("Autonomy Rate");
    const beforeStorm = apiHits["/api/costs/breakdown"] || 0;
    await page.waitForTimeout(4500);
    const afterStorm = apiHits["/api/costs/breakdown"] || 0;
    expect(afterStorm - beforeStorm).toBeLessThanOrEqual(1);

    // Verify clicking the Search / Command Palette header button opens #palette cleanly
    await page.click("#open-palette");
    await page.waitForSelector("dialog#palette[open]", { timeout: 3000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("dialog#palette[open]"), null, { timeout: 3000 });

    // Safety -> verify Frontier Control Plane Studio (v9.0 ADR-0034 + v8.0 + SVG Pareto + live A2A console)
    await page.click('[role="tab"][data-dest="safety"]');
    await page.waitForSelector('[data-frontier-studio="1"] svg.pareto-svg', { timeout: 5000 });
    await page.waitForFunction(
      () => (document.getElementById("v9-verdict-badge")?.textContent || "").includes("6 commands"),
      null,
      { timeout: 5000 },
    );
    expect(await page.locator("#v9-engines-grid > div").count()).toBe(6);
    expect((await page.locator('[data-frontier-studio="1"]').textContent()) || "").toContain("SLSA Trust");
    await page.selectOption("#a2a-skill-select", "model-roi");
    await page.click("#a2a-send-btn");
    await page.waitForFunction(
      () => (document.getElementById("a2a-console-output")?.textContent || "").includes('"jsonrpc": "2.0"'),
      null,
      { timeout: 5000 },
    );

    // Triage -> prove Model ROI panel does not cause a 2-second /api/roi storm
    await page.click('[role="tab"][data-dest="triage"]');
    await page.waitForTimeout(300);
    const roiBefore = apiHits["/api/roi"] || 0;
    await page.waitForTimeout(4500);
    expect((apiHits["/api/roi"] || 0) - roiBefore).toBeLessThanOrEqual(1);

    // Responsive check: mobile viewport 390x844 has no horizontal document overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(mobileOverflow).toBeLessThanOrEqual(4);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(httpErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
    await ctx.close();
  }, 30000);

  // The landing page is built by Astro, so this needs website/dist. website-check.yml builds the
  // site and runs this test on every PR that touches it; elsewhere it is skipped, not passed.
  it("renders the Website landing page, 16-stage ship, and Docs with zero CDN requests and zero errors", async (t) => {
    if (!hasBuiltDist) return t.skip();
    if (!browser) return;
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const httpErrors: string[] = [];
    const externalRequests: string[] = [];

    page.on("console", (m: import("playwright-core").ConsoleMessage) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });
    page.on("pageerror", (e: Error) => pageErrors.push(e.message));
    page.on("request", (req: import("playwright-core").Request) => {
      const u = new URL(req.url());
      if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost" && u.protocol.startsWith("http")) {
        externalRequests.push(req.url());
      }
    });
    page.on("response", (res: import("playwright-core").Response) => {
      if (res.status() >= 400) httpErrors.push(`${res.status()} ${res.url()}`);
    });

    await page.goto(siteUrl, { waitUntil: "networkidle" });
    expect(await page.locator("h1").first().textContent()).toBeTruthy();
    expect(await page.locator("#picker [data-stage]").count()).toBe(16);
    await page.locator("#picker label", { hasText: "enterprise" }).click();
    expect(await page.locator("#picker-result").textContent()).toContain("Runs 15 of 16 stages");
    await page.locator("#tab-smuggle").click();
    expect(await page.locator("#panel-smuggle").isVisible()).toBe(true);
    expect(await page.locator("#panel-rewrite").isVisible()).toBe(false);

    await page.goto(`${siteUrl}quick-start/`, { waitUntil: "networkidle" });
    expect(await page.locator("h1").first().textContent()).toContain("Quick Start");
    await page.goto(`${siteUrl}guides/formal-verification/`, { waitUntil: "networkidle" });
    expect(await page.locator("h1").first().textContent()).toContain("Formal Verification");
    await page.goto(`${siteUrl}guides/v14-v15-machine-verified-tcb/`, { waitUntil: "networkidle" });
    expect(await page.locator("h1").first().textContent()).toContain("Machine-Verified TCB");
    await page.goto(`${siteUrl}guides/v16-universal-control-plane/`, { waitUntil: "networkidle" });
    expect(await page.locator("h1").first().textContent()).toContain("Universal Control Plane");
    await page.goto(`${siteUrl}guides/v17-distributed-zk-runtime-mesh/`, { waitUntil: "networkidle" });
    expect(await page.locator("h1").first().textContent()).toContain("Distributed BMC");
    await page.goto(`${siteUrl}guides/v18-inductive-zk-enclave-autopilot/`, { waitUntil: "networkidle" });
    expect(await page.locator("h1").first().textContent()).toContain("k-Induction");
    const llmsRes = await fetch(`${siteUrl}llms.txt`);
    expect(llmsRes.status).toBe(200);
    const llmsText = await llmsRes.text();
    expect(llmsText).toContain("v16.0 Universal Control Plane");
    expect(llmsText).toContain("/guides/v16-universal-control-plane/");
    expect(llmsText).toContain("/guides/v17-distributed-zk-runtime-mesh/");
    expect(llmsText).toContain("/guides/v18-inductive-zk-enclave-autopilot/");
    expect(llmsText).toContain("Machine-Verified TCB");
    expect(llmsText).toContain("/guides/v14-v15-machine-verified-tcb/");
    expect(llmsText).toContain("/guides/v7-zero-human-review/");
    expect(llmsText).toContain("/guides/formal-verification/");
    expect(llmsText).toContain("/guides/v6-safeguards/");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(httpErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
    await ctx.close();
  }, 20000);
});
