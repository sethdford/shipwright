import { expect, test } from "bun:test";
import { HIGH_RISK_NOTE, highRiskReasons } from "./high-risk-paths";

test("every path and name that the note gives makes a change wait", () => {
  const places = HIGH_RISK_NOTE.match(/[\w./]+\/(?=[, ])/g) ?? [];
  const names = /named for ([^.]+)\./.exec(HIGH_RISK_NOTE)?.[1]?.split(/, | or /) ?? [];
  expect([places.length, names.length]).toEqual([6, 16]);
  const waits = (p: string) => highRiskReasons([p]).length > 0;
  expect(places.filter((p) => !waits(`${p}a.ts`))).toEqual([]);
  // A migration is a folder; the others count in a file's name.
  expect(names.filter((n) => !waits(`src/${n}.ts`) && !waits(`src/${n}/a.ts`))).toEqual([]);
});

test("the reason names the first three files, and there is none without one", () => {
  expect(highRiskReasons(["src/a.ts", "x.sh", "y.sh", "z.sh", "w.sh"])).toEqual([
    "high-risk path(s) modified: x.sh, y.sh, z.sh",
  ]);
  expect(highRiskReasons(["src/a.ts"])).toEqual([]);
});
