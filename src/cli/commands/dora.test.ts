import { describe, expect, test } from "bun:test";
import type { ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { doraCommand } from "./dora";

function fakeObs(): ObservabilityPorts {
  return {
    activity: {} as ObservabilityPorts["activity"],
    dora: {
      hasEventsSource: async () => true,
      readEvents: async () => [],
      now: () => new Date("2026-12-16T12:00:00Z"),
    },
    logs: {} as ObservabilityPorts["logs"],
    ps: {} as ObservabilityPorts["ps"],
    status: {} as ObservabilityPorts["status"],
    vitals: {} as ObservabilityPorts["vitals"],
  };
}

describe("dora CLI command", () => {
  test("prints help, runs show/export, and returns 1 on unknown subcommand", async () => {
    const ioHelp = captureIO();
    expect(await doraCommand.run(["help"], commandContext(ioHelp))).toBe(0);
    expect(ioHelp.outLines.join("\n")).toContain("USAGE");
    expect(ioHelp.outLines.join("\n")).toContain("DORA BANDS");

    const ioShow = captureIO();
    const ctxShow = commandContext(ioShow, undefined, {}, undefined, { observability: fakeObs() });
    expect(await doraCommand.run(["show"], ctxShow)).toBe(0);
    expect(ioShow.outLines.join("\n")).toContain("Deploy Frequency");

    const ioBad = captureIO();
    const ctxBad = commandContext(ioBad, undefined, {}, undefined, { observability: fakeObs() });
    expect(await doraCommand.run(["bogus"], ctxBad)).toBe(1);
    expect(ioBad.errLines.join("\n")).toContain("Unknown command");
  });
});
