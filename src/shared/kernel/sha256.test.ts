import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { sha256Hex } from "./sha256";

const expected = (input: string | Uint8Array) => createHash("sha256").update(input).digest("hex");

test("agrees with node:crypto at every length around the block borders", () => {
  for (let length = 0; length <= 200; length++) {
    const text = "x".repeat(length);
    expect(sha256Hex(text)).toBe(expected(text));
  }
});

test("reads text as UTF-8 and takes bytes as they are", () => {
  expect(sha256Hex("héllo ✓ 船")).toBe(expected("héllo ✓ 船"));
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  expect(sha256Hex(bytes)).toBe(expected(bytes));
});
