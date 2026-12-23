import { describe, expect, test } from "bun:test";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { loadSubtaskPlan, saveSubtaskPlan } from "./subtask-plan";

/** Git in a checkout whose origin is `origin`. */
const git = (origin: string): ProcessRunner => ({
  run: async ({ argv }) => {
    const known = argv.includes("get-url") && origin !== "";
    return {
      exitCode: known ? 0 : 2,
      stdout: known ? `${origin}\n` : "",
      stderr: "",
      timedOut: false,
    };
  },
});
const task = (title: string) => ({
  title,
  description: "Do it",
  acceptance_criteria: ["It works"],
});

describe("the subtasks of an issue", () => {
  test("come back as decompose saved them, the latest ones", async () => {
    const db = createInMemoryDurability(() => Date.now());
    const calc = git("git@github.com:acme/calc.git");
    await saveSubtaskPlan(db, calc, "/a", { issue_number: 5, subtasks: [task("Old")] });
    const plan = { issue_number: 5, subtasks: [task("Parse"), task("Print")] };
    expect((await saveSubtaskPlan(db, calc, "/a", plan)).ok).toBe(true);
    const text = await loadSubtaskPlan(db, calc, "/clone/of/a", "5");
    expect(text).toContain("1. Parse: Do it\n   - It works\n2. Print: Do it");
    expect(text).not.toContain("Old");
  });

  test("never reach another issue, another repository, or a run without an issue", async () => {
    const db = createInMemoryDurability(() => Date.now());
    const calc = git("git@github.com:acme/calc.git");
    await saveSubtaskPlan(db, calc, "/a", { issue_number: 5, subtasks: [task("Parse")] });
    expect(await loadSubtaskPlan(db, calc, "/a", "6")).toBe("");
    expect(await loadSubtaskPlan(db, calc, "/a", "")).toBe("");
    expect(await loadSubtaskPlan(db, git("git@github.com:acme/shop.git"), "/a", "5")).toBe("");
    expect(await loadSubtaskPlan(db, git(""), "/a", "5")).toBe("");
  });

  test("a repository without a remote is known by its folder", async () => {
    const db = createInMemoryDurability(() => Date.now());
    await saveSubtaskPlan(db, git(""), "/a", { issue_number: 5, subtasks: [task("Parse")] });
    expect(await loadSubtaskPlan(db, git(""), "/a", "5")).toContain("1. Parse");
    expect(await loadSubtaskPlan(db, git(""), "/b", "5")).toBe("");
  });
});
