import { expect, test } from "bun:test";
import { formatCount } from "./cost-format";

test.each([
  [0, "0"],
  [12, "12"],
  [999, "999"],
  [1000, "1,000"],
  [12345, "12,345"],
  [123456, "123,456"],
  [1234567, "1,234,567"],
  [1234.9, "1,234"],
  [-1234567, "-1,234,567"],
  [-0.5, "0"],
])("formatCount(%p) is %p", (n, text) => {
  expect(formatCount(n)).toBe(text);
});
