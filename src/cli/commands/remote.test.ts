import { describe, expect, test } from "bun:test";
import type { RemotePort } from "../../contexts/orchestration";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { remoteCommand } from "./remote";

function makeFakeRemote(): { port: RemotePort; getRaw(): string | null } {
  let raw: string | null = null;
  const port: RemotePort = {
    machinesFilePath: () => "/home/u/.shipwright/machines.json",
    readMachinesRaw: () => raw,
    writeMachinesRaw: (s) => {
      raw = s;
    },
    localFileExists: () => true,
    sshCheckConnectivity: async () => true,
    sshCheckShipwright: async () => "found",
    stopDaemonOnMachine: async () => true,
    probeMachineHealth: async () => "1234|2|1",
    deployToRemote: async () => ({ ok: true, installWarn: false, verifiedVersion: "4.1.0" }),
    nowIso: () => "2026-01-01T00:00:00Z",
    nowDisplay: () => "2026-01-01 00:00:00",
    recordEvent: async () => {},
  };
  return { port, getRaw: () => raw };
}

describe("remote CLI command", () => {
  test("add, list, duplicate prevention, status, and remove lifecycle", async () => {
    const fake = makeFakeRemote();
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { remote: fake.port });

    expect(
      await remoteCommand.run(
        ["add", "builder-1", "--host", "localhost", "--path", "/opt/sw", "--max-workers", "4"],
        ctx,
      ),
    ).toBe(0);
    expect(
      await remoteCommand.run(
        ["add", "builder-1", "--host", "localhost", "--path", "/opt/sw"],
        ctx,
      ),
    ).toBe(1);
    expect(await remoteCommand.run(["list"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("builder-1");

    expect(await remoteCommand.run(["status"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("1 online");

    expect(await remoteCommand.run(["remove", "builder-1"], ctx)).toBe(0);
    expect(JSON.parse(fake.getRaw() ?? "{}").machines).toHaveLength(0);
  });
});
