import { expect, test } from "bun:test";
import { allOf, takeCount, takePart } from "./part";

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

test("a count is read, one without the option, and a wrong one is refused", () => {
  expect(takeCount(["ships"], "--at-once")).toEqual({ count: 1, rest: ["ships"] });
  expect(takeCount(["--at-once", "3", "ships"], "--at-once")).toEqual({
    count: 3,
    rest: ["ships"],
  });
  for (const wrong of ["0", "-1", "x", ""]) {
    expect(() => takeCount(["--at-once", wrong], "--at-once")).toThrow();
  }
});

test("every item is done once, and never more beside each other than allowed", async () => {
  const done: string[] = [];
  let now = 0;
  let most = 0;
  await allOf(all, 2, async (item) => {
    now += 1;
    most = Math.max(most, now);
    await Bun.sleep(1);
    now -= 1;
    done.push(item);
  });
  expect(done.toSorted()).toEqual(all);
  expect(most).toBe(2);
});
