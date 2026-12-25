import { expect, test } from "bun:test";
import { parseObject } from "./json";

test("gives the object, and nothing for any other text", () => {
  expect(parseObject(' {"a":1}\n')).toEqual({ a: 1 });
  for (const text of ["", "{", "[1]", "null", "3", '"a"', null, undefined]) {
    expect(parseObject(text)).toEqual({});
  }
});
