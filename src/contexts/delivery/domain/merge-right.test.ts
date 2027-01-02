import { describe, expect, test } from "bun:test";
import {
  type ChangeKind,
  changeKind,
  type FollowedMerge,
  historyOf,
  type MergeHistory,
  type MergeVerdictLater,
  rightMissing,
  verdictLater,
} from "./merge-right";

const NOW = Date.parse("2027-01-10T00:00:00Z");
const DAY = 86_400_000;
let pr = 0;
/** `age`: days since the merge. */
const merge = (
  age: number,
  verdict: MergeVerdictLater = "clean",
  over: Partial<FollowedMerge> = {},
): FollowedMerge => ({
  pr: ++pr,
  mergedAt: new Date(NOW - age * DAY).toISOString(),
  kind: "small",
  alone: true,
  model: "new",
  verdict,
  why: verdict === "bad" ? "reverted by #9" : "",
  touchedBy: [],
  ...over,
});
const five = (from: number, over: Partial<FollowedMerge> = {}) =>
  [0, 1, 2, 3, 4].map((i) => merge(from + i, "clean", over));
const asks = (kind: ChangeKind, merges: FollowedMerge[], over: Partial<MergeHistory> = {}) =>
  rightMissing(
    kind,
    { countedAt: new Date(NOW).toISOString(), model: "new", merges, ...over },
    NOW,
  );

describe("the right to merge alone", () => {
  test("comes with five clean merges", () => {
    expect(asks("small", five(4))).toBe("");
    expect(asks("small", five(4).slice(1))).toContain("have 4 of the 5 clean merges");
  });

  test("a merge that is too fresh to judge does not count", () => {
    expect(asks("small", [...five(4).slice(1), merge(1, "open")])).toContain("4 of the 5");
  });

  test("one bad merge takes it away until five clean ones follow", () => {
    const bad = merge(10, "bad", { pr: 77 });
    expect(asks("small", [...five(12), bad])).toContain(
      "0 of the 5 clean merges that they need to merge alone since pull request #77 turned out bad (reverted by #9)",
    );
    expect(asks("small", [...five(12), bad, ...five(4)])).toBe("");
  });

  test("a clean merge speaks for less risky kinds, and a bad one only for its own", () => {
    expect(asks("docs", five(4))).toBe("");
    expect(asks("large", five(4))).toContain("larger code changes have 0 of the 5");
    const bad = merge(3, "bad", { kind: "large" });
    expect(asks("small", [...five(4), bad])).toBe("");
    expect(asks("large", [...five(4, { kind: "large" }), bad])).toContain("0 of the 5");
  });

  test("a new model starts from zero", () => {
    expect(asks("small", five(4, { model: "old" }))).toContain("0 of the 5");
  });

  test("an old record, or one without a date, gives no right", () => {
    const old = new Date(NOW - 8 * DAY).toISOString();
    expect(asks("small", five(4), { countedAt: old })).toContain("older than 7 days");
    expect(asks("small", five(4), { countedAt: "" })).toContain("older than 7 days");
  });
});

test("a merge is bad at once, and clean only after three days", () => {
  expect(verdictLater("reverted", NOW, NOW)).toBe("bad");
  expect(verdictLater("", NOW - 2.9 * DAY, NOW)).toBe("open");
  expect(verdictLater("", NOW - 3 * DAY, NOW)).toBe("clean");
});

test("the kind follows the files and the counted lines", () => {
  const size = (lines: number, generated?: string[]) => ({ files: 1, lines, generated });
  expect(changeKind(["README.md"], size(400))).toBe("docs");
  expect(changeKind(["README.md", "src/a.test.ts"], size(9))).toBe("tests");
  expect(changeKind(["src/a.ts", "src/a.test.ts"], size(50))).toBe("small");
  expect(changeKind(["src/a.ts"], size(51))).toBe("large");
  expect(changeKind(["src/a.test.ts", "docs/cli.md"], size(3, ["docs/cli.md"]))).toBe("tests");
});

test("a record speaks only for its own repository", () => {
  const after: MergeHistory = { countedAt: "", model: "new", merges: [] };
  const text = JSON.stringify({ repo: "o/R", after });
  expect(historyOf(text, "O/r")).toEqual(after);
  expect(historyOf(text, "o/other")).toBeNull();
  expect(historyOf(JSON.stringify({ repo: "o/r" }), "o/r")).toBeNull();
  expect(historyOf("null", "o/r")).toBeNull();
});
