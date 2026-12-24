import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findReleaseGate, findSharedConcurrency, RELEASE_TESTS } from "./release-gate";

const WORKFLOWS = join(import.meta.dir, "../../.github/workflows");
const read = (file: string) => readFileSync(join(WORKFLOWS, file), "utf8");

const TEST_JOBS = RELEASE_TESTS.map(
  (file, i) => `  t${i}:\n    uses: ./.github/workflows/${file}\n`,
).join("");
const release = (jobs: string) => `on: push\njobs:\n${TEST_JOBS}${jobs}`;
const BUILD = "  build:\n    needs: [t0, t1, t2, t3]\n    steps: []\n";

test("the shipped release workflow publishes nothing before its tests pass", () => {
  expect(findReleaseGate(read("release.yml"))).toEqual([]);
});

test("the test workflows can be called together without cancelling each other", () => {
  for (const file of RELEASE_TESTS) {
    expect(read(file)).toContain("\n  workflow_call:");
    expect(findSharedConcurrency(file, read(file))).toEqual([]);
  }
  const shared = "concurrency:\n  group: release-x\n";
  expect(findSharedConcurrency("test.yml", shared)).toHaveLength(1);
});

test("a job that waits through another job is gated", () => {
  expect(findReleaseGate(release(`${BUILD}  publish:\n    needs: build\n`))).toEqual([]);
});

test("a job that skips one test workflow is reported", () => {
  const jobs = `${BUILD}  publish:\n    needs: [t0, t1, t2]\n`;
  expect(findReleaseGate(release(jobs))).toEqual(["publish: does not wait for release-bake.yml"]);
});

test("a release without tests is reported for every test workflow", () => {
  const found = findReleaseGate("on: push\njobs:\n  build:\n    steps: []\n");
  expect(found).toEqual(RELEASE_TESTS.map((file) => `no job runs ${file}`));
});

test.each(["always()", "!cancelled()", "success() || failure()"])("if: %s is refused", (cond) => {
  const jobs = `${BUILD}  publish:\n    needs: build\n    if: "${cond}"\n`;
  expect(findReleaseGate(release(jobs))).toEqual([
    "publish: its if: lets it run after a failed test",
  ]);
});

test("a test job that may be skipped or fail is refused", () => {
  const yaml = release(BUILD).replace("  t1:\n", "  t1:\n    continue-on-error: true\n");
  expect(findReleaseGate(yaml)).toEqual([
    "t1: a release test may have no if: and no continue-on-error:",
  ]);
});

test("a release that shortens a test through its inputs is refused", () => {
  const yaml = release(BUILD).replace("  t3:\n", "  t3:\n    with:\n      minutes: 1\n");
  expect(findReleaseGate(yaml)).toEqual(["t3: a release test runs as it is, without with:"]);
});
