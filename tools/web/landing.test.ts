import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ATTACKS } from "../../website/src/landing/attacks";
import { CHECKS } from "../../website/src/landing/checks";
import { SAIL_COUNT } from "../../website/src/landing/model";
import { STAGES, TEMPLATES } from "../../website/src/landing/stages";

const ROOT = resolve(import.meta.dir, "..", "..");
const page = readFileSync(join(ROOT, "website/src/pages/index.astro"), "utf8");

test("the ship carries one sail for each pipeline stage", () => {
  expect(STAGES).toHaveLength(SAIL_COUNT);
});

test("every template on the page only uses stages the ship can show", () => {
  for (const t of TEMPLATES) {
    expect(t.runs.filter((id) => !STAGES.includes(id))).toEqual([]);
    expect(t.waits.filter((id) => !t.runs.includes(id))).toEqual([]);
  }
});

test("each attack on the page has its own way of hitting the ship", () => {
  expect(page.match(/^ {4}verdict: "/gm)).toHaveLength(ATTACKS.length);
});

// no-cdn.ts does not read .astro files, so the landing markup is checked here.
test("the landing page loads nothing from another origin", () => {
  expect(page).not.toMatch(/\b(src|srcset|poster)\s*=\s*[{"'`]+\s*(https?:)?\/\//i);
  expect(page).not.toMatch(/<link\b(?![^>]*rel="canonical")[^>]*href="(https?:)?\/\//i);
});

test("each check at the wheel points at one line in both versions of its file", () => {
  for (const { id, bad, good } of CHECKS) {
    const marked = [bad, good].map((t) => t.file.filter((line) => line.startsWith("!")).length);
    expect([id, ...marked]).toEqual([id, 1, 1]);
  }
});
