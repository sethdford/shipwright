// @vitest-environment node
// The page shows what the TypeScript daemon wrote, and its buttons reach the daemon's runs: a real
// server, the real `shipwright dashboard feed`, and a run journal as the daemon leaves it.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { endDashboard, startDashboard } from "./browser-harness.js";

/** A factory with a dashboard, and runs of issue 7 started as the daemon starts them. */
class Factory {
  readonly home = mkdtempSync(join(tmpdir(), "sw-daemon-page-"));
  private readonly runs: ChildProcess[] = [];
  private server: ChildProcess | null = null;
  private url = "";
  /** Written once: a run that starts while the file is written again would find it empty, and end. */
  private readonly cli = this.write("sw/src/cli.ts", "setInterval(() => {}, 1000);");

  write(path: string, text: string): string {
    const file = join(this.home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  }

  startRun(): number {
    const run = spawn("bun", [this.cli, "pipeline", "start", "--issue", "7"], { stdio: "ignore", detached: true });
    this.runs.push(run);
    return run.pid as number;
  }

  async open(events: Array<[string, object]>): Promise<void> {
    this.write(".shipwright/daemon.pid", String(process.pid));
    const seed = `
      const { Database } = require("bun:sqlite");
      const db = new Database(${JSON.stringify(join(this.home, ".shipwright", "durability.db"))}, { create: true });
      db.run("CREATE TABLE journal_entries (run_id TEXT, seq INTEGER, type TEXT, at TEXT, data TEXT)");
      const add = db.query("INSERT INTO journal_entries VALUES (?, ?, ?, ?, ?)");
      ${JSON.stringify(events)}.forEach(([type, data], i) =>
        add.run(type === "cost.record" ? "intelligence:costs" : "daemon:events", i, type, new Date().toISOString(), JSON.stringify(data)));
    `;
    execFileSync("bun", ["-e", seed]);
    const { proc, url } = await startDashboard(this.home, (env) =>
      spawn("bun", [join(__dirname, "..", "server.ts")], { env, stdio: "ignore" }),
    );
    this.server = proc;
    this.url = url;
  }

  async api<T>(path: string, method = "GET"): Promise<T> {
    const res = await fetch(`${this.url}${path}`, { method, headers: { "Content-Type": "application/json" } });
    return (await res.json()) as T;
  }

  isAlive(pid: number): boolean {
    return this.runs.some((run) => run.pid === pid && run.exitCode === null && run.signalCode === null);
  }

  async close(): Promise<void> {
    for (const run of this.runs) run.kill("SIGKILL");
    await endDashboard(this.server, this.home);
  }
}

type Stopped = { ok: boolean; signalled: number[] };

describe("the daemon of one repository", () => {
  const factory = new Factory();
  let run = 0;

  beforeAll(async () => {
    run = factory.startRun();
    await factory.open([
      ["daemon.started", { max_parallel: 3 }],
      ["daemon.spawn", { issue: 7, title: "Add login", pid: run }],
      ["cost.record", { issue: "7", costUsd: 1.25 }],
      ["cost.budget_set", { enabled: true, daily_budget_usd: 40 }],
    ]);
  }, 30_000);
  afterAll(() => factory.close());

  it("shows the daemon, its run, the cost and the budget", async () => {
    expect(await factory.api("/api/status")).toMatchObject({
      daemon: { running: true, pid: process.pid, maxParallel: 3 },
      pipelines: [{ issue: 7, title: "Add login", stage: "intake", cost: 1.25 }],
      cost: { total_spent: 1.25, today_spent: 1.25, daily_budget: 40 },
    });
  });

  it("shows the plan and the log of a run", async () => {
    factory.write("shipwright-worktrees/daemon-issue-7/.claude/pipeline-artifacts/plan.md", "First the form");
    factory.write(".shipwright/logs/issue-7.log", "Iteration 2/20");
    expect(await factory.api("/api/pipeline/7")).toMatchObject({ plan: "First the form" });
    expect(await factory.api("/api/logs/7")).toEqual({ content: "Iteration 2/20" });
  });

  it("the emergency brake freezes the run, and a stop ends it", async () => {
    expect(await factory.api("/api/emergency-brake", "POST")).toMatchObject({ paused: 1, running: 1 });
    const stopped = await factory.api<Stopped>("/api/intervention/7/abort", "POST");
    expect(stopped.ok).toBe(true);
    expect(stopped.signalled).toContain(run);
  }, 30_000);
});

describe("a daemon of two repositories that both have an issue 7", () => {
  const factory = new Factory();
  const web = encodeURIComponent("acme/web#7");
  let [api, other] = [0, 0];

  beforeAll(async () => {
    [api, other] = [factory.startRun(), factory.startRun()];
    for (const repo of ["acme/api", "acme/web"]) {
      const artifacts = `shipwright-worktrees/${repo}/daemon-issue-7/.claude/pipeline-artifacts`;
      factory.write(`${artifacts}/plan.md`, `The plan for ${repo}`);
      factory.write(`.shipwright/logs/${repo}/issue-7.log`, `The log of ${repo}`);
    }
    await factory.open([
      ["daemon.started", { max_parallel: 3, org: "acme" }],
      ["daemon.spawn", { issue: 7, repo: "acme/api", title: "Add login", pid: api }],
      ["daemon.spawn", { issue: 7, repo: "acme/web", title: "Fix logout", pid: other }],
    ]);
  }, 30_000);
  afterAll(() => factory.close());

  it("shows each run with its own plan and log", async () => {
    const { pipelines } = await factory.api<{ pipelines: Array<{ issue: string; title: string }> }>("/api/status");
    expect(pipelines.map(({ issue, title }) => [issue, title])).toEqual([
      ["acme/api#7", "Add login"],
      ["acme/web#7", "Fix logout"],
    ]);
    expect(await factory.api(`/api/pipeline/${web}`)).toMatchObject({ title: "Fix logout", plan: "The plan for acme/web" });
    expect(await factory.api(`/api/logs/${web}`)).toEqual({ content: "The log of acme/web" });
  });

  it("stops the run of one, and leaves the other alone", async () => {
    const stopped = await factory.api<Stopped>(`/api/intervention/${web}/abort`, "POST");
    expect(stopped.signalled).toContain(other);
    expect(factory.isAlive(api)).toBe(true);
    expect(factory.isAlive(other)).toBe(false);
  }, 30_000);
});
