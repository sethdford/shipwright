import { describe, expect, it } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runDashboardCli } from "./dashboard-cli";

function dashboard() {
  const files = new Map([["/pkg/dashboard/server.ts", "// server"]]);
  const spawned: (readonly string[])[] = [];
  const ws = {
    home: "/fake-home",
    cwd: "/fake-project",
    packageRoot: "/pkg",
    env: {},
    readText: async (p: string) => files.get(p) ?? null,
    writeText: async (p: string, c: string) => void files.set(p, c),
    exists: async (p: string) => files.has(p),
    remove: async (p: string) => void files.delete(p),
    run: async () => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }),
    spawnDetached: async (argv: readonly string[]) => spawned.push(argv),
  } as unknown as WorkspaceStore;
  const start = async (port: string) => {
    const lines: string[] = [];
    const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) };
    const code = await runDashboardCli(["start", "--port", port], ws, io, async () => null);
    return { code, text: lines.join("\n") };
  };
  const pidfile = () => files.has("/fake-home/.shipwright/dashboard.pid");
  return { start, spawned, pidfile };
}

describe("dashboard start --port", () => {
  it.each(["abc", "0", "99999", "65536", "-1", "80.5"])(
    "AC-1: refuses port %s, names it and starts nothing",
    async (port) => {
      const d = dashboard();
      const res = await d.start(port);
      expect(res.code).not.toBe(0);
      // the value on its own, not as a digit inside another number or address
      const named = new RegExp(`(?<![\\w.-])${port.replace(".", "\\.")}(?!\\w|\\.\\w)`);
      expect(res.text).toMatch(named);
      expect(d.spawned).toEqual([]);
      expect(d.pidfile()).toBe(false);
    },
  );

  it.each(["9000", "1", "65535"])(
    "AC-2: after a refused port, --port %s starts the server on it",
    async (port) => {
      const d = dashboard();
      await d.start("abc");
      const res = await d.start(port);
      expect(res.code).toBe(0);
      expect(res.text).toContain(`http://127.0.0.1:${port}`);
      expect(d.spawned).toEqual([["bun", "/pkg/dashboard/server.ts", port]]);
      expect(d.pidfile()).toBe(true);
    },
  );
});
