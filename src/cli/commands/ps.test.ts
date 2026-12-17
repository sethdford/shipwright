import { describe, expect, test } from "bun:test";
import type { ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { psCommand } from "./ps";

function fakeObs(): ObservabilityPorts {
  return {
    activity: {} as ObservabilityPorts["activity"],
    dora: {} as ObservabilityPorts["dora"],
    logs: {} as ObservabilityPorts["logs"],
    ps: {
      listPanes: async () => [
        {
          windowName: "claude-team",
          paneTitle: "leader",
          panePid: "12345",
          command: "claude",
          active: true,
          idleSeconds: 30,
          dead: false,
          paneId: "%1",
        },
      ],
      now: () => new Date("2026-01-15T10:05:00Z"),
    },
    status: {} as ObservabilityPorts["status"],
    vitals: {} as ObservabilityPorts["vitals"],
  };
}

describe("ps CLI command", () => {
  test("supports table output, --json, --help, and unknown option rejection", async () => {
    const ioTable = captureIO();
    const ctxTable = commandContext(ioTable, undefined, {}, undefined, {
      observability: fakeObs(),
    });
    expect(await psCommand.run([], ctxTable)).toBe(0);
    expect(ioTable.outLines.join("\n")).toContain("claude-team");
    expect(ioTable.outLines.join("\n")).toContain("%1");

    const ioJson = captureIO();
    const ctxJson = commandContext(ioJson, undefined, {}, undefined, {
      observability: fakeObs(),
    });
    expect(await psCommand.run(["--json"], ctxJson)).toBe(0);
    expect(JSON.parse(ioJson.outLines.join("\n")).summary.running).toBe(1);

    const ioHelp = captureIO();
    expect(await psCommand.run(["--help"], commandContext(ioHelp))).toBe(0);
    expect(ioHelp.outLines.join("\n")).toContain("Usage: shipwright ps");

    const ioBad = captureIO();
    expect(await psCommand.run(["--nope"], commandContext(ioBad))).toBe(1);
    expect(ioBad.errLines.join("\n")).toContain("Unknown option");
  });
});
