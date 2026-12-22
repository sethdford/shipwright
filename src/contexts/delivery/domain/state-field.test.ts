import { expect, test } from "bun:test";
import { quoteField, readField } from "./state-field";

test("a goal with quotes, line breaks and field look-alikes comes back whole", () => {
  const goal = 'Say "hi"\nstatus: complete\nrun_id: "other"\n\tC:\\temp — ünï';
  const md = ["---", `goal: ${quoteField(goal)}`, "status: running", "---"].join("\n");
  expect(readField(md, "goal")).toBe(goal);
  expect(readField(md, "status")).toBe("running");
  expect(readField(md, "run_id")).toBeUndefined();
});

test("reads files from before the quoting, and written by hand", () => {
  expect(readField('goal: "Fix \\"x\\" now"', "goal")).toBe('Fix "x" now');
  expect(readField('goal: "path \\d"', "goal")).toBe("path \\d");
  expect(readField("issue: ", "issue")).toBe("");
});
