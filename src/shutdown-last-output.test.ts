import { expect, test } from "bun:test";
import { describeWait } from "./shutdown";

const OLD = "no child process or agent call is running (waiting inside shipwright itself)";

test("AC-1: names the last output line when nothing is running", () => {
  for (const line of ["Steward PR #1: wait (1 check(s) still running)", "Build done"]) {
    const msg = describeWait([], [], line);
    expect(msg).toContain(`no child process or agent call is running; last output: ${line}`);
    expect(msg).not.toContain("waiting inside shipwright itself");
  }
});

test("AC-1: trims the line", () => {
  expect(describeWait([], [], "   hello  ")).toContain("last output: hello");
  expect(describeWait([], [], "   hello  ")).not.toContain("last output:    hello");
});

test("AC-2: without a last line the message is unchanged", () => {
  expect(describeWait([], [])).toBe(OLD);
  expect(describeWait([], [], undefined)).toBe(OLD);
  expect(describeWait([], [], "   ")).toBe(OLD);
});

test("AC-3: a long last line is cut to 200 characters", () => {
  const long = `${"a".repeat(200)}${"b".repeat(50)}`;
  const msg = describeWait([], [], long);
  expect(msg).toContain(`last output: ${"a".repeat(200)}`);
  expect(msg).not.toContain("b");
  const exact = "c".repeat(200);
  expect(describeWait([], [], exact)).toContain(`last output: ${exact}`);
});

test("AC-4: running children are listed and the last line is ignored", () => {
  const msg = describeWait(["pid 7 sleep"], [], "zzzmarker");
  expect(msg).toBe(describeWait(["pid 7 sleep"], []));
  expect(msg).toContain("pid 7 sleep");
  expect(msg).not.toContain("last output");
  expect(msg).not.toContain("zzzmarker");
});
