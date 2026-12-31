import { describe, expect, test } from "bun:test";
import type { FleetPort } from "../../contexts/orchestration";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { fleetCommand } from "./fleet";

function makeFakeFleet(): {
  port: FleetPort;
  files: Map<string, string>;
  sessions: Set<string>;
  events: string[];
  stopped: (string | undefined)[];
} {
  const files = new Map<string, string>();
  const sessions = new Set<string>();
  const events: string[] = [];
  const stopped: (string | undefined)[] = [];
  const port: FleetPort = {
    cwd: () => "/work/main",
    fleetStatePath: () => "/home/u/.shipwright/fleet-state.json",
    runEvents: async () => [],
    hasTmux: async () => true,
    fileExists: (p) => files.has(p),
    dirExists: (p) => p.startsWith("/repos/"),
    isGitRepo: (p) => p.startsWith("/repos/"),
    repoName: async (p) => `acme/${p.split("/").at(-1)}`,
    readTextFile: (p) => files.get(p) ?? null,
    writeTextAtomic: (p, c) => {
      files.set(p, c);
    },
    removeFile: (p) => {
      files.delete(p);
    },
    listSiblingGitRepos: () => ["/repos/api"],
    tmuxHasSession: async (s) => sessions.has(s),
    tmuxStartDaemonSession: async (s) => {
      sessions.add(s);
    },
    settle: async () => {},
    stopDaemonSession: async (s, _path, repo) => {
      sessions.delete(s);
      stopped.push(repo);
    },
    readDaemonSnapshot: async () => ({ active: "1", queued: "2", done: "3", lastPoll: "12:00:00" }),
    readMachineSummary: () => null,
    runDiscover: async () => ({ exitCode: 0, stdout: "discovered", stderr: "" }),
    emitEventLine: async (type) => {
      events.push(type);
    },
    nowIso: () => "2026-01-01T12:00:00Z",
    nowEpoch: () => 1_700_000_000,
  };
  return { port, files, sessions, events, stopped };
}

describe("fleet CLI command", () => {
  test("init, start, status, and stop lifecycle", async () => {
    const fake = makeFakeFleet();
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { fleet: fake.port });

    expect(await fleetCommand.run(["init"], ctx)).toBe(0);
    expect(fake.files.has(".claude/fleet-config.json")).toBe(true);

    expect(await fleetCommand.run(["start"], ctx)).toBe(0);
    expect(fake.sessions.has("shipwright-fleet-api")).toBe(true);
    expect(fake.events).toContain("fleet.started");

    expect(await fleetCommand.run(["status"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("Total: 1 repos  1 running");

    expect(await fleetCommand.run(["stop"], ctx)).toBe(0);
    expect(fake.sessions.size).toBe(0);
    expect(fake.events).toContain("fleet.stopped");
  });

  test("metrics says why it refuses a period, on stderr only", async () => {
    for (const value of ["-5", "0"]) {
      const io = captureIO();
      const ctx = commandContext(io, undefined, {}, undefined, { fleet: makeFakeFleet().port });
      expect(await fleetCommand.run(["metrics", "--period", value], ctx)).toBe(1);
      expect(io.errLines).toEqual([
        `✗ Invalid --period: '${value}' (must be a whole number of days, 1 or more)`,
      ]);
      expect(io.outLines).toEqual([]);
    }
  });

  test("start and status say the same, and no more, about a missing config", async () => {
    for (const command of ["start", "status"]) {
      const io = captureIO();
      const ctx = commandContext(io, undefined, {}, undefined, { fleet: makeFakeFleet().port });
      expect(await fleetCommand.run([command, "--config", "/nofile"], ctx)).toBe(1);
      expect(io.errLines).toEqual(["✗ Fleet config not found: /nofile"]);
      expect(io.outLines).toContain("▸ Run shipwright fleet init to generate one");
    }
  });

  test("start loads a named config that is there", async () => {
    const fake = makeFakeFleet();
    fake.files.set("my.json", JSON.stringify({ repos: [{ path: "/repos/api" }] }));
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { fleet: fake.port });
    expect(await fleetCommand.run(["start", "--config", "my.json"], ctx)).toBe(0);
    expect(io.errLines).toEqual(["▸ Loading fleet config: my.json"]);
    expect([...fake.sessions]).toEqual(["shipwright-fleet-api"]);
  });

  test("a daemon that ends at once is not called started", async () => {
    const fake = makeFakeFleet();
    const port = { ...fake.port, settle: async () => fake.sessions.clear() };
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { fleet: port });
    await fleetCommand.run(["init"], ctx);
    expect(await fleetCommand.run(["start"], ctx)).toBe(1);
    expect(io.outLines.join("\n")).toContain("Fleet: 0 started");
    expect(io.outLines.join("\n")).toContain("1 failed");
    expect(io.errLines.join("\n")).toContain("The daemon of api ended at once");
  });

  test("a worker pool is written down for the daemons before they look for work", async () => {
    const fake = makeFakeFleet();
    const state = "/home/u/.shipwright/fleet-state.json";
    const seen: (string | undefined)[] = [];
    const port = { ...fake.port, settle: async () => void seen.push(fake.files.get(state)) };
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { fleet: port });
    const repos = [{ path: "/repos/work/api" }, { path: "/repos/home/api" }];
    const worker_pool = { enabled: true, total_workers: 5 };
    fake.files.set(".claude/fleet-config.json", JSON.stringify({ repos, worker_pool }));
    expect(await fleetCommand.run(["start"], ctx)).toBe(0);
    const written = JSON.parse(seen[0] ?? "{}");
    expect(written.worker_pool).toEqual({ total_workers: 5, rebalance_interval_seconds: 120 });
    // Two folders of the same name are two repositories.
    expect(Object.keys(written.repos)).toEqual(["work/api", "home/api"]);
    expect([...fake.sessions]).toEqual(["shipwright-fleet-work-api", "shipwright-fleet-home-api"]);
    await fleetCommand.run(["status"], ctx);
    expect(io.outLines.join("\n")).toContain("Worker pool: 5 workers for all");
    await fleetCommand.run(["stop"], ctx);
    expect(fake.stopped).toEqual(["acme/api", "acme/api"]);
  });
});
