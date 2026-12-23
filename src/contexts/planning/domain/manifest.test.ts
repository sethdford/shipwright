import { expect, test } from "bun:test";
import { namesCriterion } from "./manifest";

test("a criterion is named by its id, or inside a function name that can hold no hyphen", () => {
  for (const text of [
    "AC-2: rejects",
    "func TestAC2Suggest(",
    "Test_AC_2",
    "fn ac_2_x()",
    "test_ac2",
  ])
    expect(namesCriterion(text, "AC-2")).toBe(true);
  for (const text of ["AC-21", "TestAC20", "MAC2", "mac2", "AC-1", ""])
    expect(namesCriterion(text, "AC-2")).toBe(false);
});
