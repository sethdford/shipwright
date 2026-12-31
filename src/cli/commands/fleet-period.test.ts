import { describe, expect, test } from "bun:test";
import type { FleetPort } from "../../contexts/orchestration";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { fleetCommand } from "./fleet";

const NOW = 1_700_000_000;

/** `fleet metrics` over one recorded run, so that a usable period always has a report. */
async function metrics(...args: string[]) {
  const run = { type: "pipeline.completed", ts: "", ts_epoch: NOW - 60, result: "success" };
  const port = {
    runEvents: async () => [run],
    nowEpoch: () => NOW,
    nowIso: () => "2026-01-01T12:00:00Z",
  } as unknown as FleetPort;
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, undefined, { fleet: port });
  const code = await fleetCommand.run(["metrics", ...args], ctx);
  return { code, text: [...io.outLines, ...io.errLines].join("\n") };
}

/** Exit non-zero, the value named as a word of its own, and no report. */
async function expectRefused(value: string, args: string[]) {
  const { code, text } = await metrics(...args);
  const named = new RegExp(`(?<![\\w.-])${value.replaceAll(".", "\\.")}(?!\\w|\\.\\d)`);
  expect({ args, refused: code !== 0 }).toEqual({ args, refused: true });
  expect(text).toMatch(named);
  expect(text).not.toContain("Period: last");
}

describe("fleet metrics --period", () => {
  test("AC-1: refuses -5 and 0 and names the value", async () => {
    for (const value of ["-5", "0"]) {
      await expectRefused(value, ["--period", value]);
      await expectRefused(value, [`--period=${value}`]);
    }
  });

  test("AC-2: refuses any other value that is not a whole number above 0", async () => {
    for (const value of ["1.5", "0.5", "abc", "30d"]) {
      await expectRefused(value, ["--period", value]);
    }
  });

  test("AC-3: uses 7 days without a period and 30 when asked, never 7 for a refused one", async () => {
    const usable: [string[], number][] = [
      [[], 7],
      [["--period", "30"], 30],
      [["--period=30"], 30],
      [["--period", "1"], 1],
    ];
    for (const [args, days] of usable) {
      const { code, text } = await metrics(...args);
      expect(code).toBe(0);
      expect(text).toContain(`last ${days} day(s)`);
    }
    const refused = await metrics("--period", "-30");
    expect(refused.code).not.toBe(0);
    expect(refused.text).not.toContain("last 7 day(s)");
  });
});
