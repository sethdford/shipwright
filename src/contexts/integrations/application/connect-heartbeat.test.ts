import { describe, expect, test } from "bun:test";
import type { ConnectPort } from "../connect-ports";
import { runHeartbeatLoop } from "./connect-heartbeat";

/** Answers one HTTP code per heartbeat, and asks the loop to stop after the last one. */
function world(codes: string[], overrides: Partial<ConnectPort> = {}) {
  const sent: Record<string, unknown>[] = [];
  const log: string[] = [];
  const slept: number[] = [];
  let goodbye = "";
  let stop: () => Promise<void> = async () => {};
  const port = {
    paths: () => ({ daemonPidFile: "daemon.pid" }),
    readPidFile: () => 77,
    isProcessAlive: () => true,
    readWork: () => ({
      activeJobs: [{ issue: 4, title: "Fix it", stage: "build" }],
      queued: [5],
      events: [
        { ts: "2026-01-01T00:00:01Z", type: "a" },
        { ts: "2026-01-01T00:00:02Z", type: "b" },
      ],
    }),
    readTeamConfig: () => null,
    nowIso: () => "now",
    resolveFullHostname: async () => "host.local",
    resolvePlatform: async () => "linux",
    sendHeartbeat: async (_url: string, payload: string) => {
      sent.push(JSON.parse(payload));
      return codes[sent.length - 1] ?? "200";
    },
    sendDisconnect: async (_url: string, payload: string) => {
      goodbye = payload;
    },
    appendConnectLog: (line: string) => void log.push(line),
    onShutdownSignal: (handler: () => Promise<void>) => {
      stop = handler;
    },
    sleep: async (ms: number) => {
      slept.push(ms / 1000);
      if (sent.length >= codes.length) await stop();
    },
    ...overrides,
  } as unknown as ConnectPort;
  const run = () => runHeartbeatLoop(port, "http://dash", "ada", "mac");
  return { run, sent, log, slept, goodbye: () => goodbye };
}

describe("the heartbeat of connect", () => {
  test("tells the dashboard what this computer works on, each event once", async () => {
    const w = world(["200", "204"]);
    expect(await w.run()).toBe(0);
    expect(w.sent[0]).toMatchObject({
      active_jobs: [{ issue: 4, title: "Fix it", stage: "build" }],
      queued: [5],
      daemon_pid: 77,
      daemon_running: true,
    });
    expect(w.sent[0]?.events).toHaveLength(2);
    expect(w.sent[1]?.events).toEqual([]);
    expect(w.slept).toEqual([10, 10]);
    expect(w.goodbye()).toContain("ada");
    expect(w.log.at(-1)).toContain("Disconnected");
  });

  test("events that did not arrive are sent again, and the waits grow", async () => {
    const w = world(["000", "500", "000", "000", "200"]);
    await w.run();
    expect(w.sent.map((p) => (p.events as unknown[]).length)).toEqual([2, 2, 2, 2, 2]);
    expect(w.slept).toEqual([5, 10, 20, 30, 10]);
    expect(w.log.filter((line) => line.includes("unreachable"))).toHaveLength(3);
  });

  test("a refused token is named, and a dead daemon is not reported as running", async () => {
    const w = world(["401"], { isProcessAlive: () => false });
    await w.run();
    expect(w.log[0]).toContain("SHIPWRIGHT_FLEET_TOKEN");
    expect(w.sent[0]).toMatchObject({ daemon_running: false });
  });
});
