import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../testing/test-env";

const CLI = join(import.meta.dir, "..", "cli.ts");
let env: TestEnv;
let source: string;

beforeAll(() => {
  env = createTestEnv();
  source = join(env.root, "sample.ts");
  const lines = Array.from(
    { length: 7 },
    (_, i) => `export const v${i} = (x: number) => x === ${i};`,
  );
  writeFileSync(source, `${lines.join("\n")}\n`);
});
afterAll(() => env.cleanup());

function mutate(...args: string[]) {
  const run = Bun.spawnSync([process.execPath, CLI, "mutate", "--file", source, ...args], {
    cwd: env.root,
    env: { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir, PATH: "/usr/bin:/bin" },
  });
  const stdout = run.stdout.toString();
  return { code: run.exitCode, stdout, all: `${stdout}\n${run.stderr.toString()}` };
}

function expectRefused(option: string, value: string) {
  const result = mutate(option, value, "--dry-run");
  expect(result.code).not.toBe(0);
  expect(result.all).toContain(option);
  expect(result.all).toContain(value);
  expect(result.all).not.toContain("Planned");
}

describe("mutate limits", () => {
  test.each([
    ["--max-mutants", "-1"],
    ["--max-mutants", "0"],
    ["--max-mutants", "1.5"],
    ["--max-mutants", "abc"],
    ["--timeout-ms", "-5"],
    ["--timeout-ms", "0"],
    ["--timeout-ms", "abc"],
  ])("AC-1: refuses %s %s", expectRefused);

  test.each([
    ["--min-score", "500"],
    ["--min-score", "-5"],
    ["--min-score", "101"],
    ["--min-score", "abc"],
  ])("AC-2: refuses %s %s", expectRefused);

  test("AC-3: accepts valid limits and applies them", () => {
    const limits = ["--max-mutants", "5", "--min-score", "80", "--timeout-ms", "1000"];
    const planned = mutate(...limits, "--dry-run");
    expect(planned.code).toBe(0);
    expect(planned.stdout).toContain("Planned 5 mutant(s)");

    // The test command always passes, so every mutant survives and the score is 0.
    for (const [minScore, code] of [
      ["0", 0],
      ["50.5", 1],
      ["100", 1],
    ] as const) {
      const args = ["--max-mutants", "1", "--min-score", minScore, "--json"];
      const result = mutate(...args, "--", process.execPath, "--version");
      expect(JSON.parse(result.stdout).minScorePct).toBe(Number(minScore));
      expect(result.code).toBe(code);
    }
  }, 30_000);
});
