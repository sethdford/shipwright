import { expect, test } from "bun:test";
import { cutDiffNote } from "./cut-diff";
import { MAX_DIFF_CHARS } from "./proof-receipt";

const file = (name: string, size: number) =>
  `diff --git a/${name} b/${name}\n${"+x\n".repeat(size)}`;

test("names the files that a cut diff leaves out or shows in part", () => {
  const diff = (file("a.ts", 10) + file("b.ts", MAX_DIFF_CHARS)).slice(0, MAX_DIFF_CHARS);
  const note = cutDiffNote(diff, ["a.ts", "b.ts", "c.ts"]);
  expect(note).toContain("- b.ts\n- c.ts");
  expect(note).not.toContain("- a.ts");
});

test("says nothing about a diff that is complete", () => {
  expect(cutDiffNote(file("a.ts", 10), ["a.ts"])).toBe("");
});
