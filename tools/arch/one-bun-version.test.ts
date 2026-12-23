import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const pinned = read(".bun-version").trim();
/** This one runs the smoke tests on the oldest version that the docs promise. */
const OLDEST = ".github/workflows/e2e-smoke.yml";

const files = readdirSync(join(root, ".github"), { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".yml"))
  .map((name) => join(".github", name));
const versionsIn = (path: string) =>
  [...read(path).matchAll(/bun-version:\s*"?([\d.]+)/g)].map((m) => m[1]);

test("every workflow tests and ships with the Bun version of .bun-version", () => {
  const others = files
    .filter((path) => path !== OLDEST)
    .flatMap((path) => versionsIn(path).map((version) => ({ path, version })));
  expect(others.length).toBeGreaterThan(20);
  expect(others.filter((o) => o.version !== pinned)).toEqual([]);
  expect(read("tools/assurance/measure.ts")).toContain(`MEASURED_WITH = "${pinned}"`);
});

test("the smoke tests run on the oldest version that package.json allows", () => {
  const { engines } = JSON.parse(read("package.json"));
  expect(versionsIn(OLDEST).map((v) => `>=${v}`)).toEqual([engines.bun]);
});
