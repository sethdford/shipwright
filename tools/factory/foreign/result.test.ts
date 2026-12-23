import { expect, test } from "bun:test";
import type { JournalEntry } from "../evidence";
import { outcomeOf, tryLine } from "./result";

const entry = (type: string, data: Record<string, unknown>) => ({ type, data }) as JournalEntry;
const facts = { ended: true, pull: false, wrong: null, journal: [], logs: "" };

test("a pull request is right only when the hidden tests pass", () => {
  expect(outcomeOf({ ...facts, pull: true }).outcome).toBe("correct_pr");
  expect(outcomeOf({ ...facts, pull: true, wrong: "1 failed" }).outcome).toBe("wrong_pr");
});

test("a run without a pull request says where it stopped and what it cost", () => {
  const journal = [
    entry("cost.record", { costUsd: 0.5 }),
    entry("cost.record", { costUsd: 0.254 }),
    entry("stage.failed", { stage: "build", error: "tests fail\nmore" }),
  ];
  expect(outcomeOf({ ...facts, journal })).toEqual({
    outcome: "no_pr",
    reason: "build: tests fail",
    cost_usd: 0.75,
  });
  expect(outcomeOf({ ...facts, ended: false }).reason).toBe("the run did not end in time");
});

test("a used-up account says nothing about the work", () => {
  const logs = "You've hit your weekly limit";
  expect(outcomeOf({ ...facts, logs }).outcome).toBe("infra_blocked");
});

test("the line links to the CI run, when there is one", () => {
  const t = { repo: "a/b", issue_url: "u", started_at: "s", minutes: 1, ...outcomeOf(facts) };
  expect(JSON.parse(tryLine(t, {})).evidence_url).toBeNull();
  const ci = { GITHUB_SERVER_URL: "https://h", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7" };
  expect(JSON.parse(tryLine(t, ci)).evidence_url).toBe("https://h/o/r/actions/runs/7");
});
