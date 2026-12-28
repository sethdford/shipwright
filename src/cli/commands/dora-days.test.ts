import { describe, expect, test } from "bun:test";
import type { ObservabilityPorts } from "../../contexts/observability";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { doraCommand } from "./dora";

const dora: ObservabilityPorts["dora"] = {
  hasEventsSource: async () => true,
  readEvents: async () => [],
  now: () => new Date("2026-12-16T12:00:00Z"),
};

async function run(...args: string[]) {
  const io = captureIO();
  const observability = { dora } as ObservabilityPorts;
  const ctx = commandContext(io, undefined, {}, undefined, { observability });
  const code = await doraCommand.run(args, ctx);
  return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}

async function expectRefused(args: readonly string[], bad: string) {
  const r = await run(...args);
  expect({ args, refused: r.code !== 0 }).toEqual({ args, refused: true });
  // The value must appear as a whole token, not as part of another word or number.
  expect(r.err).toMatch(new RegExp(`(?<![\\w.-])${bad.replace(".", "\\.")}(?!\\w|\\.\\w)`));
  expect(r.out).not.toMatch(/Metrics Trends \(Last|Current \(last/);
}

describe("dora number of days", () => {
  test("AC-1: trends refuses a bad number of days and names it", async () => {
    for (const bad of ["abc", "-5", "0", "7.5", "7abc"]) await expectRefused(["trends", bad], bad);
  });

  test("AC-2: compare refuses a bad number in either position and names it", async () => {
    const cases = [
      ["x", "7", "x"],
      ["7", "x", "x"],
      ["0", "14", "0"],
      ["14", "-5", "-5"],
    ] as const;
    for (const [current, previous, bad] of cases) {
      await expectRefused(["compare", current, previous], bad);
    }
  });

  test("AC-3: valid day counts still report their period, unlike near misses", async () => {
    const cases = [
      [["trends"], "(Last 7 Days)"],
      [["trends", "30"], "(Last 30 Days)"],
      [["compare", "7", "14"], "Current (last 7 days) vs Previous (14 days)"],
    ] as const;
    for (const [args, heading] of cases) {
      const r = await run(...args);
      expect(r.code).toBe(0);
      expect(r.out).toContain(heading);
    }
    await expectRefused(["trends", "30d"], "30d");
    await expectRefused(["compare", "7", "14d"], "14d");
  });
});
