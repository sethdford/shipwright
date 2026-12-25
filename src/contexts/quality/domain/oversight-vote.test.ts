import { expect, test } from "bun:test";
import { DEFAULT_OVERSIGHT_CONFIG, DEFAULT_OVERSIGHT_MEMBERS } from "./oversight";
import { tally } from "./oversight-vote";

const [security, architecture, reliability] = DEFAULT_OVERSIGHT_MEMBERS.map(({ id }) => id);
const verdictOf = (cast: Readonly<Record<string, boolean>>, more: object = {}) => {
  const votes = Object.entries(cast).map(([member, approve]) => ({ member, approve, reason: "r" }));
  const config = { ...DEFAULT_OVERSIGHT_CONFIG, ...more };
  return tally(DEFAULT_OVERSIGHT_MEMBERS, votes, config).verdict;
};
const all = (a: boolean, b: boolean, c: boolean) => ({
  ...{ [`${security}`]: a, [`${architecture}`]: b, [`${reliability}`]: c },
});

test("the weight of the votes decides", () => {
  expect(verdictOf(all(true, true, true))).toBe("approved");
  expect(verdictOf(all(false, false, false))).toBe("rejected");
  // 2.7 of 3.7 are for it.
  expect(verdictOf(all(true, true, false))).toBe("approved");
  expect(verdictOf(all(false, false, true))).toBe("rejected");
  // 2.2 of 3.7: less than two thirds, on either side.
  expect(verdictOf(all(false, true, true))).toBe("deadlock");
});

test("without a quorum nothing passes", () => {
  expect(verdictOf({})).toBe("pending");
  expect(verdictOf({ [`${security}`]: true })).toBe("pending");
  expect(verdictOf({ [`${security}`]: true }, { quorum: 1 })).toBe("approved");
});

test("a vote of somebody who is not on the board has no weight", () => {
  expect(verdictOf({ stranger: true, other: true })).toBe("pending");
});
