import { describe, expect, test } from "bun:test";
import { HARDER_LABEL } from "./classify";
import { foldSplits } from "./split";
import { buildRecord, renderMarkdown } from "./summary";
import type { IssueRecord, Outcome, RawIssue } from "./types";

const day = (d: number) => `2026-12-${d}T12:00:00Z`;

const raw = (number: number, over: Partial<RawIssue> = {}): RawIssue => ({
  number,
  title: `Issue ${number}`,
  open: false,
  labels: [],
  piece: null,
  labelled: [],
  botComments: [],
  runs: [],
  prs: [],
  ...over,
});

const line = (issue: number, outcome: Outcome, over: Partial<IssueRecord> = {}): IssueRecord => ({
  issue,
  title: `Issue ${issue}`,
  group: "main",
  fresh: false,
  outcome,
  why: outcome === "merged_alone" ? "" : `why ${issue}`,
  pr: issue + 100,
  firstRunAt: day(20 + (issue % 10)),
  runIds: [issue],
  handRestarts: 0,
  runMinutes: 10,
  costUsd: 1.25,
  ...over,
});

const piece = (index: number) => raw(10 + index, { piece: { parent: 7, index, of: 3 } });
/** Issue 7 as three pieces, 11 to 13; only those with an outcome were tried. */
function fold(outcomes: readonly Outcome[], parent: Partial<RawIssue> = {}, own?: IssueRecord) {
  const lines = outcomes.map((o, i) => line(11 + i, o));
  const issues = [raw(7, { open: true, ...parent }), piece(3), piece(1), piece(2)];
  return foldSplits([line(1, "stopped"), ...lines, ...(own ? [own] : [])], issues);
}
const big = (...args: Parameters<typeof fold>) => fold(...args).find((l) => l.issue === 7);

describe("a split issue", () => {
  test("is one line that stands for all its pieces", () => {
    const lines = fold(["merged_alone", "merged_alone", "merged_alone"], { open: false });
    expect(lines.map((l) => l.issue)).toEqual([1, 7]);
    expect(lines[1]).toMatchObject({
      title: "Issue 7",
      outcome: "merged_alone",
      why: "",
      firstRunAt: day(21),
      runIds: [11, 12, 13],
      runMinutes: 30,
      costUsd: 3.75,
      pieces: [11, 12, 13],
    });
  });

  test("did no better than its worst piece", () => {
    const helped = big(["merged_alone", "merged_by_person", "merged_after_restart"]);
    expect(helped).toMatchObject({ outcome: "merged_by_person", why: "why 12", pr: 112 });
    expect(big(["merged_alone", "stopped"])).toMatchObject({ outcome: "stopped", why: "why 12" });
    expect(big(["pr_open"])?.outcome).toBe("pr_open");
  });

  test("is still running while pieces are left to do", () => {
    expect(big(["merged_alone"])).toMatchObject({ outcome: "running", why: "" });
    expect(big(["merged_alone", "running"])?.outcome).toBe("running");
  });

  test("stopped when nobody will do the pieces that are left", () => {
    const why = "The split stopped before all its pieces were done";
    const stuck = { labels: ["split:parent", "split:stuck"] };
    expect(big(["merged_alone"], stuck)).toMatchObject({ outcome: "stopped", why });
    expect(big(["merged_alone"], { open: false })).toMatchObject({ outcome: "stopped", why });
  });

  test("keeps its own earlier runs, and the split was then a person's restart", () => {
    const own = line(7, "stopped", { costUsd: null });
    const all: Outcome[] = ["merged_alone", "merged_alone", "merged_alone"];
    expect(big(all, { open: false }, own)).toMatchObject({
      outcome: "merged_after_restart",
      runIds: [7, 11, 12, 13],
      costUsd: null,
    });
  });

  test("is harder only when the big issue was labelled before the first run", () => {
    const labelled = (d: number) => ({ labelled: [{ label: HARDER_LABEL, at: day(d) }] });
    expect(big(["pr_open"], labelled(20))?.group).toBe("harder");
    expect(big(["pr_open"], labelled(22))?.group).toBe("main");
  });

  test("counts once in the rate, and the table names its pieces", () => {
    const lines = fold(["merged_alone", "merged_alone", "merged_alone"], { open: false });
    const record = buildRecord("o/r", "2026-11-26", Date.parse(day(24)), lines);
    expect(record.all).toMatchObject({ tried: 2, mergedAlone: 1 });
    expect(renderMarkdown(record)).toContain("(as [#11](https://github.com/o/r/issues/11), [#12]");
  });

  test("whose big issue was not read stops the record", () => {
    expect(() => foldSplits([line(11, "merged_alone")], [piece(1)])).toThrow("#7");
  });
});
