import { describe, expect, test } from "bun:test";
import { NOT_RED, notRedCause, notRedMessage } from "./acceptance-not-red";

describe("notRedCause", () => {
  test("the last attempt names the cause", () => {
    const detail = "attempt 1: rejected: ✗ a\nattempt 2: writer failed or timed out";
    expect(notRedCause(detail)).toBe("writer failed or timed out");
  });

  test("without attempts, the first rejection of the proof", () => {
    expect(notRedCause("--- out ---\n✗ tests/a.test.ts: already passes\n    evidence")).toBe(
      "tests/a.test.ts: already passes",
    );
  });

  test("says so when nothing was recorded, and keeps a long cause short", () => {
    expect(notRedCause("  \n")).toBe("no attempt recorded why");
    expect(notRedCause(`attempt 1: ${"x".repeat(500)}`).length).toBe(200);
  });
});

describe("notRedMessage", () => {
  test("does not repeat a detail that is only the cause", () => {
    const m = notRedMessage("already passes", "enforce");
    expect(m.split("\n")).toHaveLength(2);
    expect(m.startsWith(`${NOT_RED}: already passes`)).toBe(true);
  });

  test("warn mode does not tell the person to switch to warn", () => {
    expect(notRedMessage("", "warn")).not.toContain("--acceptance warn");
    expect(notRedMessage("", "enforce")).toContain("--acceptance warn");
  });
});
