import { expect, test } from "bun:test";
import { describeWait } from "./shutdown";

const OLD = "no child process or agent call is running (waiting inside shipwright itself)";

test("AC-1: names the last output line when nothing is running", () => {
  for (const line of ["Steward PR #1: wait (1 check(s) still running)", "Steward PR #2: merged"]) {
    const text = describeWait([], [], line);
    expect(text).toContain(`last output: ${line}`);
    expect(text).toContain("no child process or agent call is running; last output:");
    expect(text).not.toContain("waiting inside shipwright itself");
  }
});

test("AC-1: the line is trimmed", () => {
  expect(describeWait([], [], "   hello world \n")).toContain("last output: hello world");
  expect(describeWait([], [], "   hello world \n")).not.toContain("last output:  ");
});

test("AC-2: no last line gives today's message", () => {
  expect(describeWait([], [])).toBe(OLD);
  expect(describeWait([], ["pid 3, exit 0"])).toBe(`${OLD}\n  last to finish:\n    pid 3, exit 0`);
  expect(describeWait([], [], undefined)).toBe(OLD);
  expect(describeWait([], [], "   ")).toBe(OLD);
});

test("AC-3: a last line over 200 characters is cut to 200", () => {
  const text = describeWait([], [], "x".repeat(250));
  expect(text).toContain(`last output: ${"x".repeat(200)}`);
  expect(text).not.toContain("x".repeat(201));
  const exact = describeWait([], [], "y".repeat(200));
  expect(exact).toContain(`last output: ${"y".repeat(200)}`);
});

test("AC-4: a running child is listed and the last line is not shown", () => {
  const text = describeWait(["pid 7, 12 min: bash foo.sh"], [], "Steward PR #1: wait");
  expect(text).toBe(
    "waiting on 1 child process(es) or agent call(s):\n    pid 7, 12 min: bash foo.sh",
  );
  expect(text).not.toContain("Steward");
  expect(describeWait(["pid 8: a", "pid 9: b"], [], "zzz")).not.toContain("zzz");
});
