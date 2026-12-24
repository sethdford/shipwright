// @vitest-environment node
// The page shows what the TypeScript daemon wrote, and its buttons reach the daemon's runs: a real
// server, the real `shipwright dashboard feed`, and a run journal as the daemon leaves it.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const home = mkdtempSync(join(tmpdir(), "sw-daemon-page-"));
const children: ChildProcess[] = [];
let base: string;
let run: ChildProcess;

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/** A run of issue 7, started as the daemon starts it. */
function startRun(): ChildProcess {
  mkdirSync(join(home, "sw", "src"), { recursive: true });
  const cli = join(home, "sw", "src", "cli.ts");
  writeFileSync(cli, "setInterval(() => {}, 1000);");
  return spawn("bun", [cli, "pipeline", "start", "--issue", "7"], { stdio: "ignore", detached: true });
}

function writeJournal(events: Array<[string, object]>): void {
  const file = join(home, ".shipwright", "durability.db");
  const seed = `
    const { Database } = require("bun:sqlite");
    const db = new Database(${JSON.stringify(file)}, { create: true });
    db.run("CREATE TABLE journal_entries (run_id TEXT, seq INTEGER, type TEXT, at TEXT, data TEXT)");
    const add = db.query("INSERT INTO journal_entries VALUES (?, ?, ?, ?, ?)");
    ${JSON.stringify(events)}.forEach(([type, data], i) =>
      add.run(type === "cost.record" ? "intelligence:costs" : "daemon:events", i, type, new Date().toISOString(), JSON.stringify(data)));
  `;
  execFileSync("bun", ["-e", seed]);
}

async function api<T>(path: string, method = "GET"): Promise<T> {
  const res = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json" } });
  return (await res.json()) as T;
}

beforeAll(async () => {
  mkdirSync(join(home, ".shipwright"), { recursive: true });
  run = startRun();
  children.push(run);
  writeFileSync(join(home, ".shipwright", "daemon.pid"), String(process.pid));
  writeJournal([
    ["daemon.started", { max_parallel: 3 }],
    ["daemon.spawn", { issue: 7, title: "Add login", pid: run.pid }],
    ["cost.record", { issue: "7", costUsd: 1.25 }],
    ["cost.budget_set", { enabled: true, daily_budget_usd: 40 }],
  ]);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: home, SHIPWRIGHT_DASHBOARD_PORT: String(port) };
  children.push(spawn("bun", [join(__dirname, "..", "server.ts")], { env, stdio: "ignore" }));
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dashboard server failed to start");
}, 20_000);

afterAll(() => {
  for (const child of children) child.kill("SIGKILL");
  rmSync(home, { recursive: true, force: true });
});

it("shows the daemon, its run, the cost and the budget", async () => {
  expect(await api("/api/status")).toMatchObject({
    daemon: { running: true, pid: process.pid, maxParallel: 3 },
    pipelines: [{ issue: 7, title: "Add login", stage: "intake", cost: 1.25 }],
    cost: { total_spent: 1.25, today_spent: 1.25, daily_budget: 40 },
  });
});

it("the emergency brake freezes the run, and a stop ends it", async () => {
  expect(await api("/api/emergency-brake", "POST")).toMatchObject({ paused: 1, running: 1 });
  const stopped = await api<{ ok: boolean; signalled: number[] }>("/api/intervention/7/abort", "POST");
  expect(stopped.ok).toBe(true);
  expect(stopped.signalled).toContain(run.pid);
}, 30_000);
