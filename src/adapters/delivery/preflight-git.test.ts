import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { ShellPipelinePreflight } from "./budget-and-cost";

let env: TestEnv | null = null;
afterEach(() => env?.cleanup());

function checkWith(gitSays: string) {
  env = createTestEnv();
  const scripts = join(env.root, "scripts");
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(scripts, "sw"), "");
  const runner: ProcessRunner = {
    run: async ({ argv }) => ({
      exitCode: 0,
      stdout: argv[1] === "--version" ? gitSays : "/bin/tool",
      stderr: "",
      timedOut: false,
    }),
  };
  return new ShellPipelinePreflight(runner, {}, scripts).check(env.root);
}

describe("the check before a run", () => {
  test("names an old git, which would otherwise stop the run much later", async () => {
    const r = await checkWith("git version 2.39.5");
    expect(r.ok ? "" : r.error.message).toContain("git 2.40 or newer is needed, and this is 2.39");
  });

  test("lets every later git pass", async () => {
    for (const v of [
      "git version 2.40.0",
      "git version 2.52.0 (Apple Git-154)",
      "git version 3.0.1",
    ])
      expect((await checkWith(v)).ok).toBe(true);
  });
});
