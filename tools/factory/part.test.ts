import { expect, test } from "bun:test";
import { takePart } from "./part";

const all = ["a", "b", "c", "d", "e"];

test("the parts share the scenarios, each in exactly one", () => {
  const parts = ["1/3", "2/3", "3/3"].map((p) => all.filter(takePart(["--part", p]).part));
  expect(parts).toEqual([["a", "d"], ["b", "e"], ["c"]]);
  expect(all.filter(takePart([]).part)).toEqual(all);
  expect(takePart(["--keep", "--part", "1/2", "ships"]).rest).toEqual(["--keep", "ships"]);
});

test("a part that does not exist is refused, so no scenario is left out in silence", () => {
  for (const wrong of ["4/3", "0/3", "2", "x/y", ""]) {
    expect(() => takePart(["--part", wrong])).toThrow();
  }
});
