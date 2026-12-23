import { describe, expect, test } from "bun:test";
import type { DoraStore, ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { roiCommand } from "./roi";

describe("roi CLI command", () => {
  test("renders JSON model ROI report from observability DoraStore", async () => {
    const now = new Date("2026-12-18T13:00:00Z");
    const nowEpoch = Math.floor(now.getTime() / 1000);
    const dora: DoraStore = {
      hasEventsSource: async () => true,
      readEvents: async () => [
        {
          type: "pipeline.completed",
          tsEpoch: nowEpoch - 120,
          result: "success",
          outcome: "merged",
          model: "sonnet",
          costUsd: 2,
        },
        {
          type: "pipeline.completed",
          tsEpoch: nowEpoch - 240,
          result: "success",
          outcome: "merged",
          model: "sonnet",
          costUsd: 2,
        },
      ],
      now: () => now,
    };
    const obs = { dora } as unknown as ObservabilityPorts;
    const io = captureIO();
    const rc = await roiCommand.run(
      ["--days", "7", "--json"],
      commandContext(io, undefined, {}, undefined, { observability: obs }),
    );
    expect(rc).toBe(0);
    const report = JSON.parse(io.outLines.join("")) as {
      totalMerged: number;
      blendedCostPerMergedPrUsd: number;
      models: Array<{ model: string; riskGrade: string }>;
    };
    expect(report.totalMerged).toBe(2);
    expect(report.blendedCostPerMergedPrUsd).toBe(2);
    expect(report.models[0]?.model).toBe("sonnet");
    expect(report.models[0]?.riskGrade).toBe("A");
  });
});
