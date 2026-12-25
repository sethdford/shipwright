import { expect, test } from "bun:test";
import { fnv1a } from "./fnv";

test("gives the published FNV-1a values", () => {
  expect(fnv1a("")).toBe("811c9dc5");
  expect(fnv1a("a")).toBe("e40c292c");
  expect(fnv1a("foobar")).toBe("bf9cf968");
});
