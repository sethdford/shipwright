import { expect, test } from "bun:test";
import { scanSatisficingSignals } from "./satisfix";

test("finds skipped tests, checks that are always true, and stubs in a diff", () => {
  const diff = [
    "+++ b/src/foo.test.ts",
    "@@ -1,2 +1,4 @@",
    "+it.skip('hard edge case', () => {});",
    "+expect(true).toBe(true);",
    "+// TODO: handle overflow later",
  ].join("\n");
  expect(scanSatisficingSignals(diff).map((s) => s.rule)).toEqual([
    "skipped_test",
    "tautological_assert",
    "placeholder_stub",
  ]);
  expect(scanSatisficingSignals("+export const ok = 1;\n")).toEqual([]);
});
