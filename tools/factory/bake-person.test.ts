import { expect, test } from "bun:test";
import { asksForReviews, waitingPulls } from "./bake-person";

const pull = (number: number, issue: number) => ({ number, body: `Closes #${issue}` });

test("only pull requests that nothing works on wait for a person", () => {
  const pulls = [pull(11, 1), pull(12, 2), pull(13, 3), pull(14, 40)];
  const issues = [
    { number: 1, labels: ["in-progress"] },
    { number: 2, labels: [] },
    { number: 3, labels: ["pipeline/failed"] },
    { number: 4, labels: [] },
  ];
  expect(waitingPulls(pulls, issues)).toEqual([
    { pull: 12, issue: 2, failed: false },
    { pull: 13, issue: 3, failed: true },
  ]);
});

test("a person comes when the daemon says that the reviews stop it, and not after it went on", () => {
  const said = (type: string, gate: string) => ({
    stream: "daemon:events",
    type,
    at: 0,
    data: { gate },
  });
  const held = said("daemon.held", "review_wip");
  expect(asksForReviews([])).toBe(false);
  expect(asksForReviews([held])).toBe(true);
  expect(asksForReviews([held, said("daemon.freed", "review_wip")])).toBe(false);
  expect(asksForReviews([held, said("daemon.held", "budget")])).toBe(false);
});
