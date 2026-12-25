import { expect, test } from "bun:test";
import { isCoolingDown, outcomeOf, type Proposal, renderProposal, weakness } from "./strategic";

const PROPOSAL: Proposal = {
  title: "Round totals",
  strategy: "P1: exact numbers",
  problem: "Totals show ten digits.",
  acceptance: ["total(0.1, 0.2) is 0.3"],
  files: ["calc.ts", "new.ts"],
};

test("a cycle rests for four hours", () => {
  expect(isCoolingDown(null, 100_000)).toBe(false);
  expect(isCoolingDown(100_000 - 14_399, 100_000)).toBe(true);
  expect(isCoolingDown(100_000 - 14_400, 100_000)).toBe(false);
});

test("a proposal needs an end and at least one real file", () => {
  const files = new Set(["calc.ts"]);
  expect(weakness(PROPOSAL, files)).toBeNull();
  expect(weakness({ ...PROPOSAL, acceptance: [] }, files)).toContain("when it is done");
  expect(weakness({ ...PROPOSAL, files: ["made-up.ts"] }, files)).toContain("no file");
});

test("the issue says why, when it is done, and who proposed it", () => {
  const body = renderProposal(PROPOSAL);
  expect(body).toContain("**Strategy:** P1: exact numbers");
  expect(body).toContain("- [ ] total(0.1, 0.2) is 0.3");
  expect(body).toContain("Add the label `shipwright` to have it built");
});

test("only an issue closed as completed was shipped", () => {
  expect(outcomeOf({ open: true, completed: false })).toBe("open");
  expect(outcomeOf({ open: false, completed: true })).toBe("shipped");
  expect(outcomeOf({ open: false, completed: false })).toBe("dropped");
});
