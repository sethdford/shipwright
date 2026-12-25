import { expect, test } from "bun:test";
import { strengthFor } from "./escalation";

const failed = (...classes: ("execution" | "transient")[]) => classes.map((cls) => ({ cls }));

test("each failed try makes the next one a step stronger: first the model, then the effort", () => {
  const usual = { model: "sonnet", effortLevel: "" };
  expect(strengthFor(usual, [])).toEqual(usual);
  expect(strengthFor(usual, failed("execution"))).toEqual({ model: "opus", effortLevel: "" });
  expect(strengthFor(usual, failed("execution", "execution"))).toEqual({
    ...{ model: "opus", effortLevel: "xhigh" },
  });
});

test("a network fault, the top of the scale and an unknown model change nothing", () => {
  const usual = { model: "opus", effortLevel: "max" };
  expect(strengthFor({ ...usual, effortLevel: "" }, failed("transient")).effortLevel).toBe("");
  expect(strengthFor(usual, failed("execution"))).toEqual(usual);
  expect(strengthFor({ model: "claude-x", effortLevel: "low" }, failed("execution"))).toEqual({
    ...{ model: "claude-x", effortLevel: "medium" },
  });
});
