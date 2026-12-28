import { describe, expect, test } from "bun:test";
import type { ConnectPort } from "../../contexts/integrations";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { connectCommand } from "./connect";

function setup() {
  const spawned: string[] = [];
  const pids: number[] = [];
  const port = {
    paths: () => ({ pidFile: "connect.pid", connectLog: "connect.log" }),
    ensureShipwrightDir: () => {},
    readPidFile: () => pids[0] ?? null,
    writePidFile: (pid: number) => void pids.push(pid),
    removePidFile: () => void pids.splice(0),
    isProcessAlive: () => true,
    readTeamConfig: () => null,
    readDefaultDashboardPort: () => 8767,
    resolveGitUserName: async () => "dev",
    resolveShortHostname: async () => "box",
    spawnHeartbeatWorker: async (url: string) => {
      spawned.push(url);
      return 4242;
    },
    recordEvent: async () => {},
  } as unknown as ConnectPort;
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, undefined, { connect: port });
  const start = (url: string) => connectCommand.run(["start", "--url", url], ctx);
  const output = () => [...io.outLines, ...io.errLines].join("\n");
  return { spawned, pids, start, output };
}

describe("connect start --url validation", () => {
  test.each(["notaurl", "ftp://host"])("AC-1: refuses %s and starts nothing", async (url) => {
    const { spawned, pids, start, output } = setup();
    const code = await start(url);
    expect(spawned).toEqual([]);
    expect(pids).toEqual([]);
    expect(code).not.toBe(0);
    expect(output()).toContain(url);
    expect(output()).not.toContain("Connect started");
  });

  test.each([
    ["notaurl", "http://localhost:8767"],
    ["ftp://host", "https://dash.example.com"],
  ])("AC-2: after refusing %s, %s starts as before", async (bad, good) => {
    const { spawned, pids, start, output } = setup();
    await start(bad);
    expect(await start(good)).toBe(0);
    expect(spawned).toEqual([good]);
    expect(pids).toEqual([4242]);
    expect(output()).toContain("Connect started (PID 4242)");
  });
});
