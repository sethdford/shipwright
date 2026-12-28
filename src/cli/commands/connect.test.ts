import { describe, expect, test } from "bun:test";
import type { ConnectPort, TeamConfig } from "../../contexts/integrations";
import { parseTeamConfig } from "../../contexts/integrations";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { connectCommand } from "./connect";

function makeFakeConnect(opts?: {
  alivePids?: Set<number>;
  stdinToken?: string | null;
  verifyResponse?: string;
}): {
  port: ConnectPort;
  pids: Map<string, number>;
  savedConfig: TeamConfig | null;
  verifyCalls: string[];
} {
  const pids = new Map<string, number>();
  const alive = opts?.alivePids ?? new Set<number>();
  const verifyCalls: string[] = [];
  let savedConfig: TeamConfig | null = null;
  const port: ConnectPort = {
    paths: () => ({
      shipwrightDir: "/home/u/.shipwright",
      pidFile: "/home/u/.shipwright/connect.pid",
      teamConfigFile: "/home/u/.shipwright/team-config.json",
      connectLog: "/home/u/.shipwright/connect.log",
      daemonPidFile: "/home/u/.shipwright/daemon.pid",
    }),
    ensureShipwrightDir: () => {},
    readPidFile: (p) => pids.get(p) ?? null,
    writePidFile: (pid) => {
      pids.set("/home/u/.shipwright/connect.pid", pid);
      alive.add(pid);
    },
    removePidFile: () => {
      pids.delete("/home/u/.shipwright/connect.pid");
    },
    isProcessAlive: (pid) => alive.has(pid),
    stopProcess: async (pid) => {
      alive.delete(pid);
    },
    processStartTime: async () => "Mon Feb 9 10:30:45 2026",
    readTeamConfig: () => savedConfig,
    saveTeamConfig: (json) => {
      savedConfig = parseTeamConfig(json);
    },
    readWork: async () => ({ activeJobs: [], queued: [], events: [] }),
    readDefaultDashboardPort: () => 8767,
    resolveGitUserName: async () => "git-dev",
    resolveShortHostname: async () => "mac-01",
    resolveFullHostname: async () => "mac-01.local",
    resolvePlatform: async () => "darwin",
    readTokenFromFile: () => opts?.stdinToken ?? null,
    readTokenFromStdin: async () => opts?.stdinToken ?? null,
    verifyInvite: async (url, token) => {
      verifyCalls.push(`${url}:${token}`);
      return (
        opts?.verifyResponse ??
        '{"valid":true,"dashboard_url":"http://localhost:8767","team_name":"alpha"}'
      );
    },
    sendHeartbeat: async () => "200",
    sendDisconnect: async () => {},
    spawnHeartbeatWorker: async () => 4242,
    appendConnectLog: () => {},
    nowIso: () => "2026-02-09T10:30:45Z",
    sleep: async () => {},
    onShutdownSignal: () => {},
    recordEvent: async () => {},
  };
  return {
    port,
    pids,
    get savedConfig() {
      return savedConfig;
    },
    verifyCalls,
  };
}

describe("connect CLI command", () => {
  test("start, status, duplicate start rejection, and stop lifecycle", async () => {
    const fake = makeFakeConnect();
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { connect: fake.port });

    expect(await connectCommand.run(["start", "--url", "http://dash:8767"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("Connect started (PID 4242)");

    expect(await connectCommand.run(["start"], ctx)).toBe(1);
    expect(io.errLines.join("\n")).toContain("Connect already running");

    expect(await connectCommand.run(["status"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("connected (PID 4242)");

    expect(await connectCommand.run(["stop"], ctx)).toBe(0);
    expect(fake.pids.has("/home/u/.shipwright/connect.pid")).toBe(false);
  });

  test("join refuses token arguments and verifies stdin token securely", async () => {
    const fake = makeFakeConnect({ stdinToken: "valid-token-123" });
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { connect: fake.port });

    expect(await connectCommand.run(["join", "--token", "secret-123456"], ctx)).toBe(1);
    expect(io.errLines.join("\n")).not.toContain("secret-123456");

    expect(await connectCommand.run(["join", "--url", "http://localhost:8767"], ctx)).toBe(0);
    expect(fake.savedConfig?.team_name).toBe("alpha");
    expect(fake.savedConfig?.invite_token).toBe("valid-token-123");
  });

  test.each<[string, Record<string, string>, string]>([
    ["DASHBOARD_URL", { DASHBOARD_URL: "notaurl" }, ""],
    ["the team config", {}, "ftp://host"],
  ])("start refuses a bad address from %s", async (_source, env, configUrl) => {
    const fake = makeFakeConnect();
    if (configUrl) fake.port.saveTeamConfig(JSON.stringify({ dashboard_url: configUrl }));
    const io = captureIO();
    const ctx = commandContext(io, undefined, env, undefined, { connect: fake.port });

    expect(await connectCommand.run(["start"], ctx)).toBe(1);
    expect(io.errLines.join("\n")).toContain(env.DASHBOARD_URL ?? configUrl);
    expect(fake.pids.size).toBe(0);
  });
});
