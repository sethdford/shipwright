import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createFakeDaemonPorts } from "../../testing/fake-daemon-ports";
import { daemonCommand } from "./daemon";

describe("daemon CLI command", () => {
  test("prints help for no args, help, --help and returns 1 for unknown subcommand", async () => {
    const io1 = captureIO();
    expect(await daemonCommand.run(["--help"], commandContext(io1))).toBe(0);
    expect(io1.outLines.join("\n")).toContain("shipwright daemon");

    const io2 = captureIO();
    expect(await daemonCommand.run(["not-a-cmd"], commandContext(io2))).toBe(1);
    expect(io2.errLines.join("\n")).toContain("Unknown command");
  });

  test("dispatches init, status, logs, patrol --dry-run, and start refusal in test mode", async () => {
    const { ports } = createFakeDaemonPorts({ testMode: true });
    const mkCtx = () => {
      const io = captureIO();
      return { io, ctx: commandContext(io, undefined, {}, undefined, { daemon: ports }) };
    };

    const init = mkCtx();
    expect(await daemonCommand.run(["init"], init.ctx)).toBe(0);
    expect(init.io.outLines.join("\n")).toContain("Created");

    const status = mkCtx();
    expect(await daemonCommand.run(["status"], status.ctx)).toBe(0);
    expect(status.io.outLines.join("\n")).toContain("Stopped");

    const logs = mkCtx();
    expect(await daemonCommand.run(["logs"], logs.ctx)).toBe(0);
    expect(logs.io.outLines.join("\n")).toContain("No daemon log found");

    const patrol = mkCtx();
    expect(
      await daemonCommand.run(["patrol", "--dry-run", "--once", "--no-github"], patrol.ctx),
    ).toBe(0);
    expect(patrol.io.outLines.join("\n")).toContain("Patrol");

    const start = mkCtx();
    expect(await daemonCommand.run(["start", "--no-github"], start.ctx)).toBe(1);
    expect(start.io.errLines.join("\n")).toContain("SHIPWRIGHT_TEST_MODE=1");
  });
});
