import { describe, expect, test } from "bun:test";
import type { FleetPort } from "../../contexts/orchestration";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { fleetCommand } from "./fleet";

const repo = { path: "/repos/api", repo: "acme/api", session: "shipwright-fleet-api" };
const fleetState = JSON.stringify({ started_at: "2026-01-01T12:00:00Z", repos: { api: repo } });

async function fleet(args: string[], running: boolean, configs: string[] = []) {
  const files = new Map(configs.map((path) => [path, '{"repos":[{"path":"/repos/api"}]}']));
  if (running) files.set("/state.json", fleetState);
  const port = {
    fleetStatePath: () => "/state.json",
    fileExists: (p: string) => files.has(p),
    readTextFile: (p: string) => files.get(p) ?? null,
    nowIso: () => "2026-01-01T12:00:00Z",
    hasTmux: async () => true,
    tmuxHasSession: async () => true,
    readMachineSummary: () => null,
    readDaemonSnapshot: async () => ({ active: "1", queued: "2", done: "3", lastPoll: "12:00" }),
  } as unknown as FleetPort;
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, undefined, { fleet: port });
  const code = await fleetCommand.run(args, ctx);
  return { code, out: io.outLines.join("\n"), all: [...io.outLines, ...io.errLines].join("\n") };
}

describe("fleet status --config", () => {
  test.each([
    { args: ["--config", "/nofile"], path: "/nofile", running: false },
    { args: ["--config=other/fleet.json"], path: "other/fleet.json", running: false },
    { args: ["--config", "/gone.json"], path: "/gone.json", running: true },
  ])("AC-1: missing $path is reported (running: $running)", async ({ args, path, running }) => {
    const status = await fleet(["status", ...args], running);
    const start = await fleet(["start", ...args], running);
    expect(status.code).not.toBe(0);
    expect(status.all).toContain(`Fleet config not found: ${path}`);
    expect(start.all).toContain(`Fleet config not found: ${path}`);
  });

  test.each([
    { running: false, shows: "No fleet running" },
    { running: true, shows: "Total: 1 repos  1 running" },
  ])("AC-2: status without a missing config shows $shows", async ({ running, shows }) => {
    const plain = await fleet(["status"], running);
    const named = await fleet(["status", "--config", "my.json"], running, ["my.json"]);
    for (const result of [plain, named]) {
      expect(result.code).toBe(0);
      expect(result.out).toContain(shows);
      expect(result.all).not.toContain("not found");
    }
    // The same call with a file that is not there must not look like these.
    const missing = await fleet(["status", "--config", "my.json"], running);
    expect(missing.code).not.toBe(0);
  });
});
