import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { OrchestrationFsPort } from "../fix-ports";
import type { FleetPorts, FleetTmuxPort } from "../fleet-ports";
import { runFleetCommand } from "./fleet";

function makeMemFs(initial: Record<string, string>, dirs: string[]): OrchestrationFsPort {
  const files = new Map<string, string>(Object.entries(initial));
  const dirSet = new Set<string>(dirs);
  return {
    exists: (p) => files.has(p) || dirSet.has(p),
    isDir: (p) => dirSet.has(p),
    readText: (p) => {
      const v = files.get(p);
      return v === undefined ? err({ kind: "not_found", message: p }) : ok(v);
    },
    writeText: (p, c) => {
      files.set(p, c);
      return ok(undefined);
    },
    appendText: (p, c) => {
      files.set(p, (files.get(p) ?? "") + c);
      return ok(undefined);
    },
    removeFile: (p) => {
      files.delete(p);
      return ok(undefined);
    },
    listDir: (d) => {
      const names = new Set<string>();
      for (const k of [...files.keys(), ...dirSet]) {
        if (k.startsWith(`${d}/`)) {
          const rest = k.slice(d.length + 1);
          const first = rest.split("/")[0];
          if (first) names.add(first);
        }
      }
      return [...names];
    },
    mkdirp: (d) => {
      dirSet.add(d);
    },
    expandHome: (p) => p,
    basename: (p) => p.split("/").filter(Boolean).pop() ?? p,
    dirname: (p) => p.split("/").slice(0, -1).join("/") || "/",
    join: (...parts) => parts.join("/").replace(/\/+/g, "/"),
  };
}

function makeTmux(
  existing = new Set<string>(),
): FleetTmuxPort & { started: string[]; killed: string[] } {
  const started: string[] = [];
  const killed: string[] = [];
  return {
    started,
    killed,
    hasTmux: async () => true,
    hasSession: async (name) => existing.has(name),
    newSession: async (name) => {
      started.push(name);
      existing.add(name);
      return ok(undefined);
    },
    sendInterrupt: async () => {},
    killSession: async (name) => {
      killed.push(name);
      existing.delete(name);
    },
  };
}

function makeIo() {
  const out: string[] = [];
  const errLines: string[] = [];
  return {
    out,
    errLines,
    io: { out: (s: string) => out.push(s), err: (s: string) => errLines.push(s) },
  };
}

describe("runFleetCommand", () => {
  test("init creates config template and detects sibling git repos", async () => {
    const fs = makeMemFs({}, ["/work/proj", "/work/api", "/work/api/.git"]);
    const ports: FleetPorts = {
      durability: createInMemoryDurability(() => 1_700_000_000_000),
      fs,
      tmux: makeTmux(),
      runDiscover: async () => 0,
      now: () => 1_700_000_000_000,
      cwd: "/work/proj",
      fleetDir: "/home/.shipwright",
      eventsPath: "/home/.shipwright/events.jsonl",
      scriptDir: "/repo/scripts",
      version: "4.1.0",
    };
    const cap = makeIo();
    expect(await runFleetCommand(["init"], ports, cap.io)).toBe(0);
    expect(cap.out.join("\n")).toContain("Generated fleet config");
    const cfg = fs.readText("/work/proj/.claude/fleet-config.json");
    expect(cfg.ok && JSON.parse(cfg.value).repos).toEqual([{ path: "/work/api" }]);
  });

  test("start, status, and stop lifecycle", async () => {
    const configText = JSON.stringify({
      repos: [
        { path: "/repos/api", template: "hotfix", max_parallel: 5, watch_label: "deploy-me" },
      ],
      defaults: {
        watch_label: "ready-to-build",
        pipeline_template: "autonomous",
        max_parallel: 2,
        model: "opus",
      },
    });
    const fs = makeMemFs({ "/cfg/fleet.json": configText }, ["/repos/api", "/repos/api/.git"]);
    const tmux = makeTmux();
    const ports: FleetPorts = {
      durability: createInMemoryDurability(() => 1_700_000_000_000),
      fs,
      tmux,
      runDiscover: async () => 0,
      now: () => 1_700_000_000_000,
      cwd: "/work",
      fleetDir: "/home/.shipwright",
      eventsPath: "/home/.shipwright/events.jsonl",
      scriptDir: "/repo/scripts",
      version: "4.1.0",
    };
    const c1 = makeIo();
    expect(await runFleetCommand(["start", "--config", "/cfg/fleet.json"], ports, c1.io)).toBe(0);
    expect(tmux.started).toEqual(["shipwright-fleet-api"]);
    expect(fs.exists("/repos/api/.claude/.fleet-daemon-config.json")).toBe(true);

    const c2 = makeIo();
    expect(await runFleetCommand(["status"], ports, c2.io)).toBe(0);
    expect(c2.out.join("\n")).toContain("api");
    expect(c2.out.join("\n")).toContain("running");

    const c3 = makeIo();
    expect(await runFleetCommand(["stop"], ports, c3.io)).toBe(0);
    expect(tmux.killed).toEqual(["shipwright-fleet-api"]);
    expect(fs.exists("/home/.shipwright/fleet-state.json")).toBe(false);
  });

  test("metrics renders JSON and human dashboard", async () => {
    const nowSec = 1_700_000_000;
    const events = [
      JSON.stringify({
        ts_epoch: nowSec - 10,
        type: "pipeline.completed",
        result: "success",
        repo: "api",
      }),
      JSON.stringify({
        ts_epoch: nowSec - 5,
        type: "pipeline.completed",
        result: "failure",
        repo: "web",
      }),
    ].join("\n");
    const fs = makeMemFs({ "/home/.shipwright/events.jsonl": events }, []);
    const ports: FleetPorts = {
      durability: createInMemoryDurability(() => 1_700_000_000_000),
      fs,
      tmux: makeTmux(),
      runDiscover: async () => 0,
      now: () => nowSec * 1000,
      cwd: "/work",
      fleetDir: "/home/.shipwright",
      eventsPath: "/home/.shipwright/events.jsonl",
      scriptDir: "/repo/scripts",
      version: "4.1.0",
    };
    const c1 = makeIo();
    expect(await runFleetCommand(["metrics", "--period", "7", "--json"], ports, c1.io)).toBe(0);
    expect(JSON.parse(c1.out.join("\n")).aggregate.completed).toBe(2);
  });
});
