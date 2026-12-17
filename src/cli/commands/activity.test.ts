import { describe, expect, test } from "bun:test";
import type { ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { activityCommand } from "./activity";

function fakeObs(hasEvents = true): ObservabilityPorts {
  return {
    activity: {
      hasEventsSource: async () => hasEvents,
      readEvents: async () => [
        {
          ts: "2026-01-15T10:00:00Z",
          tsEpoch: 1_768_480_800,
          type: "commit",
          agent: "builder1",
          message: "Add feature",
        },
      ],
      watchEvents: async () => {},
      now: () => new Date("2026-01-15T10:30:00Z"),
    },
    dora: {} as ObservabilityPorts["dora"],
    logs: {} as ObservabilityPorts["logs"],
    ps: {} as ObservabilityPorts["ps"],
    status: {} as ObservabilityPorts["status"],
    vitals: {} as ObservabilityPorts["vitals"],
  };
}

describe("activity CLI command", () => {
  test("supports help, stats, missing-events failure, and unknown subcommand", async () => {
    const ioHelp = captureIO();
    expect(await activityCommand.run(["--help"], commandContext(ioHelp))).toBe(0);
    expect(ioHelp.outLines.join("\n")).toContain("USAGE");

    const ioStats = captureIO();
    const ctxStats = commandContext(ioStats, undefined, {}, undefined, {
      observability: fakeObs(true),
    });
    expect(await activityCommand.run(["stats"], ctxStats)).toBe(0);
    expect(ioStats.outLines.join("\n")).toContain("Total Events: 1");

    const ioEmpty = captureIO();
    const ctxEmpty = commandContext(ioEmpty, undefined, {}, undefined, {
      observability: fakeObs(false),
    });
    expect(await activityCommand.run(["snapshot"], ctxEmpty)).toBe(1);
    expect(ioEmpty.errLines.join("\n")).toContain("No events yet");

    const ioBad = captureIO();
    expect(await activityCommand.run(["bogus"], commandContext(ioBad))).toBe(1);
  });
});
