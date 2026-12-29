import { describe, expect, it } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runDashboardCli } from "./dashboard-cli";

function createMockWorkspace(alivePids: ReadonlySet<string> = new Set()) {
  const files = new Map<string, string>();
  files.set("/pkg/dashboard/server.ts", "// server");
  const runs: string[][] = [];
  const spawned: Array<{ argv: readonly string[]; cwd?: string; logPath?: string }> = [];
  const ws: WorkspaceStore = {
    home: "/tmp/test-home",
    cwd: "/tmp/user-project",
    packageRoot: "/pkg",
    env: {},
    runEvents: async () => [],
    appendText: async () => {},
    async readText(p) {
      return files.get(p) ?? null;
    },
    async writeText(p, c) {
      files.set(p, c);
    },
    async exists(p) {
      return files.has(p);
    },
    async listDir() {
      return [];
    },
    async remove(p) {
      files.delete(p);
    },
    async run(argv) {
      runs.push([...argv]);
      if (argv[0] === "kill" && argv[1] === "-0") {
        const alive = alivePids.has(argv[2] ?? "");
        return { exitCode: alive ? 0 : 1, stdout: "", stderr: "", timedOut: false };
      }
      return { exitCode: 0, stdout: "ok", stderr: "", timedOut: false };
    },
    async spawnDetached(argv, opts) {
      spawned.push({ argv, cwd: opts?.cwd, logPath: opts?.logPath });
      return 42424;
    },
  };
  return { ws, files, runs, spawned };
}

const noDaemon = async () => null;

describe("runDashboardCli", () => {
  it("starts the packaged dashboard server from packageRoot and writes pidfile", async () => {
    const { ws, files, spawned } = createMockWorkspace();
    const out: string[] = [];
    const code = await runDashboardCli(
      ["start", "--port", "9090"],
      ws,
      {
        out: (l) => out.push(l),
        err: () => {},
      },
      noDaemon,
    );
    expect(code).toBe(0);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.argv).toEqual(["bun", "/pkg/dashboard/server.ts", "9090"]);
    expect(spawned[0]?.cwd).toBe("/pkg");
    expect(files.get("/tmp/test-home/.shipwright/dashboard.pid")).toBe("42424\n");
    expect(out[0]).toContain("http://127.0.0.1:9090");
  });

  it.each([
    { args: [], env: undefined, code: 0, says: ":8767 " },
    { args: [], env: "9001", code: 0, says: ":9001 " },
    { args: ["--port", "9000"], env: "abc", code: 0, says: ":9000 " },
    { args: [], env: "abc", code: 1, says: "SHIPWRIGHT_DASHBOARD_PORT: 'abc'" },
    { args: ["--port"], env: undefined, code: 1, says: "--port: ''" },
    { args: ["--port", ""], env: "9001", code: 1, says: "--port: ''" },
    { args: ["--port", "1e3"], env: undefined, code: 1, says: "--port: '1e3'" },
  ])("start $args with env port $env exits $code", async ({ args, env, code, says }) => {
    const { ws, spawned } = createMockWorkspace();
    const lines: string[] = [];
    const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) };
    const withEnv = { ...ws, env: { SHIPWRIGHT_DASHBOARD_PORT: env } };
    expect(await runDashboardCli(["start", ...args], withEnv, io, noDaemon)).toBe(code);
    expect(lines.join("\n")).toContain(says);
    expect(spawned).toHaveLength(code === 0 ? 1 : 0);
  });

  it("refuses a bad port even when a dashboard is already running", async () => {
    const { ws, files } = createMockWorkspace(new Set(["9999"]));
    files.set("/tmp/test-home/.shipwright/dashboard.pid", "9999\n");
    const io = { out: () => {}, err: () => {} };
    expect(await runDashboardCli(["start", "--port", "abc"], ws, io, noDaemon)).toBe(1);
  });

  it("reports running status when pid is alive and clears stale pidfile when dead", async () => {
    const live = createMockWorkspace(new Set(["9999"]));
    live.files.set("/tmp/test-home/.shipwright/dashboard.pid", "9999\n");
    const liveOut: string[] = [];
    expect(
      await runDashboardCli(
        ["status"],
        live.ws,
        { out: (l) => liveOut.push(l), err: () => {} },
        noDaemon,
      ),
    ).toBe(0);
    expect(liveOut[0]).toContain("9999");

    const stale = createMockWorkspace(new Set());
    stale.files.set("/tmp/test-home/.shipwright/dashboard.pid", "8888\n");
    const staleOut: string[] = [];
    expect(
      await runDashboardCli(
        ["status"],
        stale.ws,
        { out: (l) => staleOut.push(l), err: () => {} },
        noDaemon,
      ),
    ).toBe(0);
    expect(staleOut[0]).toContain("stale");
    expect(stale.files.has("/tmp/test-home/.shipwright/dashboard.pid")).toBe(false);
  });

  it("prints the feed of the web dashboard as one line of JSON", async () => {
    const out: string[] = [];
    const io = { out: (l: string) => out.push(l), err: () => {} };
    expect(await runDashboardCli(["feed"], createMockWorkspace().ws, io, noDaemon)).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0] ?? "")).toMatchObject({ daemon: null, events: [] });
  });

  it("sends SIGTERM and removes pidfile on stop", async () => {
    const { ws, files, runs } = createMockWorkspace(new Set(["42424"]));
    files.set("/tmp/test-home/.shipwright/dashboard.pid", "42424\n");
    const out: string[] = [];
    expect(
      await runDashboardCli(["stop"], ws, { out: (l) => out.push(l), err: () => {} }, noDaemon),
    ).toBe(0);
    expect(runs).toContainEqual(["kill", "-TERM", "42424"]);
    expect(files.has("/tmp/test-home/.shipwright/dashboard.pid")).toBe(false);
  });
});
