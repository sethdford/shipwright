import { describe, expect, test } from "bun:test";
import {
  addMachineToRegistry,
  findMachine,
  isLocalhost,
  parseHealthOutput,
  parseMachinesRegistry,
  parseRemoteArgs,
  removeMachineFromRegistry,
  serializeMachinesRegistry,
  validateAddMachine,
} from "./remote";
import {
  renderMachineHealthTable,
  renderMachineListTable,
  renderRemoteHelp,
} from "./remote-render";

describe("remote domain", () => {
  test("parses subcommands, aliases, and options", () => {
    expect(parseRemoteArgs([])).toEqual({ kind: "help" });
    expect(
      parseRemoteArgs(["add", "b1", "--host", "10.0.0.1", "--path=/opt/sw", "--max-workers=8"]),
    ).toEqual({
      kind: "add",
      name: "b1",
      opts: {
        host: "10.0.0.1",
        user: "",
        path: "/opt/sw",
        maxWorkers: "8",
        role: "",
        stopDaemon: false,
        json: false,
      },
    });
    expect(parseRemoteArgs(["rm", "b1", "--stop-daemon"])).toEqual({
      kind: "remove",
      name: "b1",
      stopDaemon: true,
    });
    expect(parseRemoteArgs(["ls", "--json"])).toEqual({ kind: "list", json: true });
    expect(parseRemoteArgs(["status"])).toEqual({ kind: "status" });
    expect(parseRemoteArgs(["deploy", "b1"])).toEqual({ kind: "deploy", name: "b1" });
    expect(parseRemoteArgs(["list", "--bogus"])).toEqual({
      kind: "unknown-option",
      option: "--bogus",
    });
  });

  test("validates add inputs and manages machines registry", () => {
    expect(isLocalhost("localhost")).toBe(true);
    expect(isLocalhost("127.0.0.1")).toBe(true);
    expect(isLocalhost("10.0.0.5")).toBe(false);

    const baseOpts = {
      host: "localhost",
      user: "",
      path: "/opt/sw",
      maxWorkers: "4",
      role: "primary",
      stopDaemon: false,
      json: false,
    };
    expect(validateAddMachine("", baseOpts).ok).toBe(false);
    expect(validateAddMachine("m1", { ...baseOpts, role: "boss" }).ok).toBe(false);
    expect(validateAddMachine("m1", { ...baseOpts, maxWorkers: "abc" }).ok).toBe(false);
    expect(validateAddMachine("m1", baseOpts)).toEqual({
      ok: true,
      role: "primary",
      maxWorkers: 4,
    });

    const empty = parseMachinesRegistry('{"machines":[]}') ?? { machines: [] };
    const added = addMachineToRegistry(empty, {
      name: "m1",
      host: "localhost",
      role: "primary",
      ssh_user: null,
      shipwright_path: "/opt/sw",
      max_workers: 4,
      registered_at: "2026-01-01T00:00:00Z",
    });
    expect(findMachine(added, "m1")?.host).toBe("localhost");
    expect(parseMachinesRegistry(serializeMachinesRegistry(added))?.machines).toHaveLength(1);
    expect(removeMachineFromRegistry(added, "m1").machines).toHaveLength(0);
    expect(renderMachineListTable(added.machines)).toContain("m1");
    expect(renderRemoteHelp("4.1.0")).toContain("shipwright remote");
  });

  test("parses health probe output and renders health table", () => {
    expect(parseHealthOutput("1234|5|2", false)).toEqual({
      status: "online",
      activeWorkers: 2,
      heartbeats: 5,
    });
    expect(parseHealthOutput("none|0|0", true)).toEqual({
      status: "no-daemon",
      activeWorkers: 0,
      heartbeats: 0,
    });
    expect(parseHealthOutput("none|0|0", false)).toEqual({
      status: "offline",
      activeWorkers: 0,
      heartbeats: 0,
    });
    const table = renderMachineHealthTable(
      [
        {
          machine: {
            name: "m1",
            host: "localhost",
            role: "primary",
            ssh_user: null,
            shipwright_path: "/opt/sw",
            max_workers: 4,
            registered_at: "2026-01-01T00:00:00Z",
          },
          status: "online",
          activeWorkers: 1,
          heartbeats: 3,
        },
      ],
      "2026-01-01 00:00:00",
    );
    expect(table).toContain("1 online");
    expect(table).toContain("1/4");
  });
});
