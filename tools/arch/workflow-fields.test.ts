import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildPlatformHygieneReport } from "../../src/contexts/platform/domain/hygiene";
import { NOT_COMPARED } from "../../src/contexts/quality/domain/regression";

// These two workflows read a field that their command never wrote, so they could never report anything.
const workflow = (name: string) =>
  readFileSync(join(import.meta.dir, "../../.github/workflows", name), "utf8");

const read = (text: string, field: RegExp) => [...text.matchAll(field)].map((m) => m[1] ?? "");

test("the platform health workflow reads counts that hygiene writes", () => {
  const found = { hardcodedFallbacks: 8, scripts: 102 } as never;
  const { counts } = buildPlatformHygieneReport(found, "");
  const fields = read(workflow("shipwright-platform-health.yml"), /'\.counts\.(\w+)/g);
  expect(fields.length).toBeGreaterThan(0);
  expect(fields.filter((field) => !(field in counts))).toEqual([]);
});

test("the regression workflow reads a field that `regression check --json` writes", () => {
  const fields = read(workflow("shipwright-regression.yml"), /jq -r '\.(\w+)/g);
  expect(fields).toEqual(["has_regression"]);
  expect(fields.filter((field) => !(field in NOT_COMPARED))).toEqual([]);
});
