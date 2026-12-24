import { describe, expect, test } from "bun:test";
import { parseCostArgs } from "./cost";

const BAD = ["abc", "-3", "0", "1.5"];

describe("cost show --period validation", () => {
  for (const v of BAD) {
    test(`AC-1: rejects --period ${v}`, () => {
      const r = parseCostArgs(["show", "--period", v]);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(String(r.error)).toContain("--period");
        expect(String(r.error)).toContain(v);
      }
    });
    test(`AC-2: rejects --period=${v}`, () => {
      const r = parseCostArgs(["show", `--period=${v}`]);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(String(r.error)).toContain("--period");
        expect(String(r.error)).toContain(v);
      }
    });
  }

  test("AC-3: --period without a value is an error", () => {
    const r = parseCostArgs(["show", "--period"]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(String(r.error)).toContain("--period");
  });

  test("AC-4: valid and absent periods still work", () => {
    const a = parseCostArgs(["show", "--period", "30"]);
    expect(a.ok && a.value.kind === "show" && a.value.periodDays).toBe(30);
    const b = parseCostArgs(["show", "--period=14"]);
    expect(b.ok && b.value.kind === "show" && b.value.periodDays).toBe(14);
    const c = parseCostArgs(["show"]);
    expect(c.ok && c.value.kind === "show" && c.value.periodDays).toBe(7);
  });
});
