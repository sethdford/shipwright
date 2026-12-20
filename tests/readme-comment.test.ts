import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8");

describe("README comment", () => {
  test("AC-1: README contains a non-empty HTML comment", () => {
    const comments = [...readme.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1].trim());
    expect(comments.length).toBeGreaterThan(0);
    expect(comments.some((c) => c.length > 0)).toBe(true);
  });

  test("AC-2: comments are well-formed and README content is preserved", () => {
    const opens = (readme.match(/<!--/g) ?? []).length;
    const closes = (readme.match(/-->/g) ?? []).length;
    expect(opens).toBeGreaterThan(0);
    expect(opens).toBe(closes);
    expect(readme).toContain("<h1 align=\"center\">Shipwright</h1>");
    expect(readme).toContain("website/src/assets/logo-dark.svg");
  });
});
