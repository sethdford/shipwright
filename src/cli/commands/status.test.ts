import { describe, expect, test } from "bun:test";
import type { ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { statusCommand } from "./status";

function fakeObs(): ObservabilityPorts {
  return {
    activity: {} as ObservabilityPorts["activity"],
    dora: {} as ObservabilityPorts["dora"],
    logs: {} as ObservabilityPorts["logs"],
    ps: {} as ObservabilityPorts["ps"],
    status: {
      listTmuxWindows: async () => [],
      listTeams: async () => [],
      listTaskLists: async () => [],
      readDaemonState: async () => null,
      readWorktreePipelineState: async () => null,
      readRecentEvents: async () => [],
      readTrackerConfig: async () => null,
      listHeartbeats: async () => [],
      listRemoteMachines: async () => [],
      readConnectedDevelopers: async () => ({
        status: null,
        dashboardUrl: "http://localhost:8767",
        curlAvailable: false,
      }),
      readDatabaseStatus: async () => null,
      now: () => new Date("2026-02-15T12:00:00Z"),
    },
    vitals: {} as ObservabilityPorts["vitals"],
  };
}

describe("status CLI command", () => {
  test("supports --help, --json, human output, and unknown flag", async () => {
    const io = captureIO();
    expect(await statusCommand.run(["--help"], commandContext(io))).toBe(0);
    expect(io.outLines.join("\n")).toContain("--json");

    const ioJson = captureIO();
    const ctxJson = commandContext(ioJson, undefined, {}, undefined, { observability: fakeObs() });
    expect(await statusCommand.run(["--json"], ctxJson)).toBe(0);
    const parsed = JSON.parse(ioJson.outLines.join("\n"));
    expect(parsed.version).toBe("4.1.0");
    expect(parsed.daemon).toBeNull();

    const ioBad = captureIO();
    expect(await statusCommand.run(["--unknown"], commandContext(ioBad))).toBe(1);
    expect(ioBad.errLines.join("\n")).toContain("Unknown option");
  });
});
