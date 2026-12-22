import { describe, expect, test } from "bun:test";
import type { ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { vitalsCommand } from "./vitals";

function fakeObs(state: string | null = "current_stage: build\n"): ObservabilityPorts {
  return {
    activity: {} as ObservabilityPorts["activity"],
    dora: {} as ObservabilityPorts["dora"],
    logs: {} as ObservabilityPorts["logs"],
    ps: {} as ObservabilityPorts["ps"],
    status: {} as ObservabilityPorts["status"],
    vitals: {
      defaultStateFile: "/repo/.claude/pipeline-state.md",
      defaultArtifactsDir: "/repo/.claude/pipeline-artifacts",
      readPipelineState: async () => state,
      readProgress: async () => null,
      writeLastHealthScore: async () => {},
      readErrorStats: async () => ({ total: 0, unique: 0 }),
      readBudgetConfig: async () => ({ enabled: false, dailyBudgetUsd: 0 }),
      readTodaySpendUsd: async () => 0,
      readAverageStageCostUsd: async () => 0.5,
      readGitDiffInsertions: async () => 0,
      now: () => new Date("2026-02-15T12:00:00Z"),
    },
  };
}

describe("vitals CLI command", () => {
  test("supports --help, --json, --score, and unknown option", async () => {
    const io = captureIO();
    expect(await vitalsCommand.run(["--help"], commandContext(io))).toBe(0);
    expect(io.outLines.join("\n")).toContain("--score");

    const ioJson = captureIO();
    const ctxJson = commandContext(ioJson, undefined, {}, undefined, { observability: fakeObs() });
    expect(await vitalsCommand.run(["--json"], ctxJson)).toBe(0);
    expect(JSON.parse(ioJson.outLines.join("\n")).health_score).toBe(79);

    const ioScore = captureIO();
    const ctxScore = commandContext(ioScore, undefined, {}, undefined, {
      observability: fakeObs(),
    });
    expect(await vitalsCommand.run(["--score"], ctxScore)).toBe(0);
    expect(ioScore.outLines).toEqual(["79"]);

    const ioNone = captureIO();
    const ctxNone = commandContext(ioNone, undefined, {}, undefined, {
      observability: fakeObs(null),
    });
    expect(await vitalsCommand.run(["--score"], ctxNone)).toBe(1);
    expect(ioNone.outLines).toEqual([]);

    const ioBad = captureIO();
    expect(await vitalsCommand.run(["--bogus"], commandContext(ioBad))).toBe(1);
    expect(ioBad.errLines.join("\n")).toContain("Unknown option");
  });
});
