import { describe, expect, test } from "bun:test";
import {
  decisionBrief,
  objectionIn,
  objectionLine,
  objectionOf,
  objectionRule,
} from "./test-objection";

describe("an objection to a locked acceptance test", () => {
  test("is offered only when a test is locked", () => {
    expect(objectionRule([])).toEqual([]);
    expect(objectionRule(["t.test.ts"])[0]).toContain("LOCKED_TEST_WRONG:");
  });

  test("is read from a line start to the end of the answer, on one line", () => {
    const answer = "Done.\n**LOCKED_TEST_WRONG: AC-3 lists no `symlink`,\n  see tests/env.rs:40";
    expect(objectionIn(answer)).toBe("AC-3 lists no `symlink`, see tests/env.rs:40");
    expect(objectionIn("I did not write LOCKED_TEST_WRONG: here")).toBeNull();
    expect(objectionIn("LOCKED_TEST_WRONG:  \n")).toBeNull();
    expect(objectionIn(`LOCKED_TEST_WRONG: ${"x".repeat(9000)}`)).toHaveLength(3000);
  });

  test("comes back from the loop's last line", () => {
    expect(objectionOf(objectionLine("AC-3 is wrong").slice(2))).toBe("AC-3 is wrong");
    expect(objectionOf("Circuit breaker tripped")).toBeUndefined();
  });

  test("tells the next build what the reader decided", () => {
    expect(decisionBrief("", false)).toBe("");
    expect(decisionBrief("The fixture has it. TESTS: FAIR", false)).toContain("The fixture has it");
    expect(decisionBrief("Line 3. TESTS: WRONG", true)).toContain("written again");
  });
});
