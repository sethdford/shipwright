import { describe, expect, test } from "bun:test";
import type { RemotePort } from "../remote-ports";
import { runRemote } from "./remote";

const ADD = ["add", "far", "--host", "far.example", "--user", "ada", "--path", "/opt/sw"];

function world(overrides: Partial<RemotePort> = {}, start: string | null = null) {
  let raw = start;
  const lines: string[] = [];
  const events: string[] = [];
  const port: RemotePort = {
    machinesFilePath: () => "machines.json",
    readMachinesRaw: () => raw,
    writeMachinesRaw: (text) => {
      raw = text;
    },
    localFileExists: () => false,
    sshCheckConnectivity: async () => true,
    sshCheckShipwright: async () => "found",
    stopDaemonOnMachine: async () => true,
    probeMachineHealth: async () => "error|0|0",
    deployToRemote: async () => ({ ok: true, installWarn: false, verifiedVersion: "9.9" }),
    nowIso: () => "now",
    nowDisplay: () => "now",
    recordEvent: async (type) => void events.push(type),
    ...overrides,
  };
  const io = { out: (l: string) => void lines.push(l), err: (l: string) => void lines.push(l) };
  const run = (...args: string[]) => runRemote(args, port, io, "1.0");
  const names = () =>
    JSON.parse(raw ?? '{"machines":[]}').machines.map((m: { name: string }) => m.name);
  return { run, events, names, said: () => lines.splice(0).join("\n") };
}

describe("remote add", () => {
  test("registers a machine that answers", async () => {
    const w = world();
    expect(await w.run(...ADD)).toBe(0);
    expect(w.said()).toContain("Shipwright found at /opt/sw");
    expect(w.names()).toEqual(["far"]);
    expect(await w.run(...ADD)).toBe(1);
    expect(w.said()).toContain("already registered");
    expect(w.events).toEqual(["remote.add"]);
  });

  test("does not register one that cannot be reached", async () => {
    const w = world({ sshCheckConnectivity: async () => false });
    expect(await w.run(...ADD)).toBe(1);
    expect(w.said()).toContain("ssh-copy-id ada@far.example");
    expect(w.names()).toEqual([]);
  });

  test("says when shipwright is not there, or could not be looked for", async () => {
    const missing = world({ sshCheckShipwright: async () => "missing" });
    await missing.run(...ADD);
    expect(missing.said()).toContain("remote deploy far");
    const unsure = world({ sshCheckShipwright: async () => "error" });
    await unsure.run(...ADD);
    expect(unsure.said()).toContain("Could not verify");
    const here = world();
    await here.run("add", "here", "--host", "localhost", "--path", "/nowhere");
    expect(here.said()).toContain("Shipwright not found at /nowhere");
  });

  test("refuses names that ssh would read as options, and numbers that are none", async () => {
    const w = world();
    const bad = [
      ["add", "x", "--host", "-oProxyCommand=id", "--path", "/p"],
      ["add", "x", "--host", "h", "--user", "-lroot", "--path", "/p"],
      ["add", "x", "--host", "h", "--path", "/p", "--max-workers", "0"],
      ["add", "x", "--host", "h", "--path", "/p", "--role", "boss"],
      ["add", "x", "--host", "h"],
      ["add"],
    ];
    for (const args of bad) expect(await w.run(...args)).toBe(1);
    expect(w.names()).toEqual([]);
  });
});

describe("remote remove, list and status", () => {
  test("remove can stop the daemon there first", async () => {
    const w = world();
    await w.run(...ADD);
    w.said();
    expect(await w.run("remove", "far", "--stop-daemon")).toBe(0);
    expect(w.said()).toContain("Daemon stopped on far");
    expect(w.names()).toEqual([]);
    expect(await w.run("remove", "far")).toBe(1);
    expect(await w.run("remove")).toBe(1);
    const stuck = world({ stopDaemonOnMachine: async () => false });
    await stuck.run(...ADD);
    await stuck.run("remove", "far", "--stop-daemon");
    expect(stuck.said()).toContain("Could not stop daemon");
  });

  test("list and status say when there is nothing", async () => {
    const w = world();
    await w.run("list");
    await w.run("status");
    expect(w.said().match(/No machines registered/g)).toHaveLength(2);
    await w.run(...ADD);
    w.said();
    await w.run("list", "--json");
    expect(JSON.parse(w.said()).machines).toHaveLength(1);
    await w.run("list");
    await w.run("status");
    expect(w.said()).toContain("1 offline");
  });

  test("a broken list of machines is not overwritten", async () => {
    const w = world({}, "{broken");
    for (const sub of [["list"], ["status"], ["deploy", "far"], ["remove", "far"], ADD]) {
      expect(await w.run(...sub)).toBe(1);
      expect(w.said()).toContain("Corrupted machines file");
    }
  });
});

describe("remote deploy", () => {
  test("tells the version that runs there now", async () => {
    const w = world();
    await w.run(...ADD);
    w.said();
    expect(await w.run("deploy", "far")).toBe(0);
    expect(w.said()).toContain("Verified: 9.9");
    expect(w.events).toContain("remote.deploy");
    expect(await w.run("deploy", "gone")).toBe(1);
    expect(await w.run("deploy")).toBe(1);
    await w.run("add", "here", "--host", "localhost", "--path", "/p");
    expect(await w.run("deploy", "here")).toBe(1);
    expect(w.said()).toContain("Cannot deploy to localhost");
  });

  test("a step that failed is named, and a doubt is not hidden", async () => {
    const outcomes = [
      [{ ok: false, failedStep: "mkdir" }, 1, "Failed to create directory /opt/sw"],
      [{ ok: false, failedStep: "rsync" }, 1, "rsync failed"],
      [{ ok: true, installWarn: true }, 0, "install.sh returned non-zero"],
      [{ ok: true, installWarn: false }, 0, "Could not verify installation"],
    ] as const;
    for (const [result, code, reason] of outcomes) {
      const answer = { installWarn: false, verifiedVersion: null, ...result };
      const w = world({ deployToRemote: async () => answer });
      await w.run(...ADD);
      expect(await w.run("deploy", "far")).toBe(code);
      expect(w.said()).toContain(reason);
    }
  });
});

test("remote help and words that it does not know", async () => {
  const w = world();
  expect(await w.run("help")).toBe(0);
  expect(await w.run("teleport")).toBe(1);
  expect(await w.run("list", "--loud")).toBe(1);
  expect(w.said()).toContain("Unknown option: --loud");
});
