import { describe, expect, test } from "bun:test";
import type { ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { logsCommand } from "./logs";

function fakeObs(): ObservabilityPorts {
  return {
    logs: {
      logsDir: "/tmp/logs",
      logsDirExists: async () => true,
      listTeamDirs: async () => [{ name: "claude-team", files: [] }],
      findTeamDir: async () => null,
      readFile: async () => "",
      writeCapturedLog: async () => {},
      listTmuxPanes: async () => [],
      captureTmuxPane: async () => null,
      followFile: async () => {},
      now: () => new Date("2026-02-15T12:00:00Z"),
    },
    activity: {} as ObservabilityPorts["activity"],
    dora: {} as ObservabilityPorts["dora"],
    ps: {} as ObservabilityPorts["ps"],
    status: {} as ObservabilityPorts["status"],
    vitals: {} as ObservabilityPorts["vitals"],
  };
}

describe("logs CLI command", () => {
  test("handles help, bad options, and list mode", async () => {
    const io = captureIO();
    expect(await logsCommand.run(["--help"], commandContext(io))).toBe(0);
    expect(io.outLines.join("\n")).toContain("--capture");

    const io2 = captureIO();
    expect(await logsCommand.run(["--bad"], commandContext(io2))).toBe(1);
    expect(io2.errLines.join("\n")).toContain("Unknown option");

    const io3 = captureIO();
    const ctx = commandContext(io3, undefined, {}, undefined, { observability: fakeObs() });
    expect(await logsCommand.run([], ctx)).toBe(0);
    expect(io3.outLines.join("\n")).toContain("claude-team");
  });
});
