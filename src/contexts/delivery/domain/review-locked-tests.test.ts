import { describe, expect, test } from "bun:test";
import { lockedTestsNote } from "./review-locked-tests";

describe("lockedTestsNote", () => {
  test("names each locked test and says the builder cannot change it", () => {
    const lock = JSON.stringify({
      commit: "a".repeat(40),
      tests: [{ path: "src/a.test.ts", sha256: "x" }, { path: "src/b.test.ts" }],
    });
    const note = lockedTestsNote(lock);
    expect(note).toContain("- src/a.test.ts\n- src/b.test.ts");
    expect(note).toContain("the builder cannot change them");
    expect(note).toContain("Do not request changes to these files");
  });

  test("says nothing without a lock, with a broken one, or with no tests", () => {
    expect(lockedTestsNote(null)).toBe("");
    expect(lockedTestsNote("{")).toBe("");
    expect(lockedTestsNote('{"tests":[]}')).toBe("");
    expect(lockedTestsNote('{"tests":[{"path":3}]}')).toBe("");
  });
});
