import { describe, expect, test } from "bun:test";
import { lockedTestConcerns, lockedTestGaps, lockedTestsNote } from "./review-locked-tests";

describe("lockedTestsNote", () => {
  test("names each locked test and says the builder cannot change it", () => {
    const lock = JSON.stringify({
      commit: "a".repeat(40),
      tests: [{ path: "src/a.test.ts", sha256: "x" }, { path: "src/b.test.ts" }],
    });
    const note = lockedTestsNote(lock);
    expect(note).toContain("- src/a.test.ts\n- src/b.test.ts");
    expect(note).toContain("the builder cannot change them");
    expect(note).toContain("tag that finding [Locked]");
    expect(note).toContain("tag that finding [Gap]");
  });

  test("says nothing without a lock, with a broken one, or with no tests", () => {
    expect(lockedTestsNote(null)).toBe("");
    expect(lockedTestsNote("{")).toBe("");
    expect(lockedTestsNote('{"tests":[]}')).toBe("");
    expect(lockedTestsNote('{"tests":[{"path":3}]}')).toBe("");
  });

  test("reads the reviewer's [Locked] findings, at most three, without list marks", () => {
    const report = [
      "# Review",
      "- [Locked] src/a.test.ts expects 3 where the issue says 4",
      "* [Blocking] something else",
      "  > [Locked] src/b.test.ts never runs",
      "- [Locked] two",
      "- [Locked] three",
      "VERDICT: APPROVE",
    ].join("\n");
    expect(lockedTestConcerns(report)).toEqual([
      "[Locked] src/a.test.ts expects 3 where the issue says 4",
      "[Locked] src/b.test.ts never runs",
      "[Locked] two",
    ]);
    expect(lockedTestConcerns("VERDICT: APPROVE")).toEqual([]);
  });

  test("tells a gap from a wrong test", () => {
    const report =
      "- [Gap] f(-1) is not tried\n- [Locked] line 3 is wrong\nNo [Gap] gaps elsewhere.";
    expect(lockedTestGaps(report)).toEqual(["[Gap] f(-1) is not tried"]);
    expect(lockedTestConcerns(report)).toEqual(["[Locked] line 3 is wrong"]);
  });

  test("[Gap] counts where a finding starts, and not inside a sentence about the tag (#9416)", () => {
    const found = [
      "[Gap] f(-1) is not tried",
      "2. **[Gap]** f(-1) is not tried",
      "- `[Gap]` f(-1) is not tried",
      "No [Locked] findings. [Gap] f(-1) is not tried",
      "src/a.ts:4: [Gap] f(-1) is not tried",
      "Tests \u2014 [Gap] f(-1) is not tried",
      "The locked tests are right, but [Gap] f(-1) is not tried",
    ];
    for (const line of found) expect([line, lockedTestGaps(line).length]).toEqual([line, 1]);
    const talk = [
      "I found no untested requirement that needs a `[Gap]` tag, and nothing wrong in the locked tests.",
      "Nothing here deserves a [Gap].",
      "Both earlier [Gap] notes are closed by the new tests.",
      "- **[Gap]:** none.",
    ];
    for (const line of talk) expect([line, lockedTestGaps(line)]).toEqual([line, []]);
  });
});
