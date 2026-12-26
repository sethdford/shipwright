import { describe, expect, test } from "bun:test";
import type { DoraStore, ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { roiCommand } from "./roi";

function obs(): ObservabilityPorts {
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
    ],
    now: () => now,
  };
  return { dora } as unknown as ObservabilityPorts;
}

async function run(args: string[]) {
  const io = captureIO();
  const rc = await roiCommand.run(
    args,
    commandContext(io, undefined, {}, undefined, { observability: obs() }),
  );
  return { rc, out: io.outLines.join(""), err: io.errLines.join("") };
}

describe("roi --days / --period validation", () => {
  for (const flag of ["--days", "--period"]) {
    for (const value of ["-5", "0", "1.5"]) {
      test(`AC-1: ${flag} ${value} is refused with an error naming the value`, async () => {
        const r = await run([flag, value]);
        expect(r.rc).not.toBe(0);
        expect(r.err).toContain(value);
        expect(r.out).not.toContain("Model ROI");
      });
    }
  }

  for (const flag of ["--days", "--period"]) {
    test(`AC-2: ${flag} 7 works`, async () => {
      const r = await run([flag, "7", "--json"]);
      expect(r.rc).toBe(0);
      expect((JSON.parse(r.out) as { totalMerged: number }).totalMerged).toBe(1);
    });
  }

  test("AC-2: no period works", async () => {
    const r = await run(["--json"]);
    expect(r.rc).toBe(0);
    expect((JSON.parse(r.out) as { totalMerged: number }).totalMerged).toBe(1);
  });
});
