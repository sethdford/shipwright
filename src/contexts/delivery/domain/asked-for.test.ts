import { describe, expect, test } from "bun:test";
import { askedForSection, judgeChangeMap, readChangeMap, unaskedFailure } from "./asked-for";

const REQUEST = "Add `--json` to cost show.\nThe total must\nstay in dollars.";
const diffOf = (...paths: string[]): string =>
  paths.map((p) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n+x`).join("\n");
const DIFF = diffOf("src/cost.ts", "src/cost.test.ts", "docs/cost.md");
const ASKED = '- CHANGE: `src/cost.ts` | prints JSON | ASKED: "add --json to cost show"';
const judge = (report: string, diff = DIFF) => judgeChangeMap(report, REQUEST, diff);

describe("the map from each change to who asked for it", () => {
  test("a change with the words of the request is fine, and tests and docs need no line", () => {
    expect(judge(`Good.\n${ASKED}\nVERDICT: APPROVE`)).toEqual({ unasked: [], unclear: [] });
  });

  test("case, quotation marks and line breaks don't make another quote", () => {
    const line = 'CHANGE: src/cost.ts | keeps dollars | ASKED: "The total must stay in dollars."';
    expect(judge(line).unclear).toEqual([]);
  });

  test("what nobody asked for is found, with what a user would notice", () => {
    const line = "CHANGE: src/cost.ts | sorts the rows | UNASKED: the order of the table changes";
    expect(judge(`${ASKED}\n${line}`).unasked).toEqual([
      "src/cost.ts: sorts the rows (the order of the table changes)",
    ]);
  });

  test("a part that the request needs is no reason to refuse", () => {
    const line = "CHANGE: src/cost.ts | reads the flag | NEEDED: no flag, no JSON";
    expect(judge(line)).toEqual({ unasked: [], unclear: [] });
  });

  test.each([
    ["words that the request does not hold", '"add --xml to cost show"'],
    ["a single word, which proves nothing", '"the"'],
  ])("a quote of %s is unclear, and stops nothing", (_, quote) => {
    const { unasked, unclear } = judge(`CHANGE: src/cost.ts | prints XML | ASKED: ${quote}`);
    expect(unasked).toEqual([]);
    expect(unclear).toEqual([
      "src/cost.ts: prints XML: the request does not hold the quoted words",
    ]);
  });

  test("a code file that the map leaves out is named", () => {
    expect(judge(ASKED, diffOf("src/cost.ts", "src/extra.ts")).unclear).toEqual([
      "src/extra.ts: the review does not say what its change is for",
    ]);
  });

  test("a review without a map says nothing, and that is said", () => {
    expect(judge("VERDICT: APPROVE")).toEqual({
      unasked: [],
      unclear: ["the review does not say who asked for each part"],
    });
  });

  test("talk about the form is no line of the map", () => {
    expect(readChangeMap("Each CHANGE: line names a file | and UNASKED: is rare")).toEqual([]);
    expect(readChangeMap("CHANGE: a.ts | b | UNASKED:")).toEqual([]);
  });

  test("a | in the description stays in it", () => {
    const [change] = readChangeMap("CHANGE: a.ts | takes a|b | NEEDED: the parser has both");
    expect(change).toMatchObject({ what: "takes a|b", reason: "NEEDED" });
  });
});

describe("what the engineer and the pull request are told", () => {
  test("the engineer hears which part to take out, and that the rest stays", () => {
    const said = unaskedFailure(["a.ts: sorts (order changes)"]);
    expect(said).toContain("leave the rest as it is");
    expect(said).toEndWith("a.ts: sorts (order changes)");
  });

  test("the section is code, so a reviewer's words mention nobody; without a doubt there is none", () => {
    const section = askedForSection({ unasked: ["a.ts: asks @someone"], unclear: [] });
    expect(section).toContain("\n    - a.ts: asks @someone");
    expect(askedForSection({ unasked: [], unclear: [] })).toBe("");
  });
});
