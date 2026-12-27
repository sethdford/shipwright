import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";

const CLI = resolve(import.meta.dir, "../../cli.ts");

async function runCli(args: readonly string[]) {
  const env = createTestEnv();
  try {
    writeFileSync(join(env.root, "empty.json"), "{}");
    writeFileSync(join(env.root, "query.ts"), 'export const q = "select 1";\n');
    const argv = ["env", `HOME=${env.home}`, `SHIPWRIGHT_STATE_DIR=${env.stateDir}`, "bun", CLI];
    const res = await new BunProcessRunner().run({
      argv: [...argv, ...args],
      cwd: env.root,
      timeoutMs: 30_000,
    });
    return { exitCode: res.exitCode, output: `${res.stdout}${res.stderr}` };
  } finally {
    env.cleanup();
  }
}

describe("a check with nothing to check does not pass (ADR-0045)", () => {
  test.each(["prove --cve query.ts", "prove --cve"])("%s", async (command) => {
    const { exitCode, output } = await runCli(command.split(" "));
    expect(exitCode).not.toBe(0);
    expect(output).not.toMatch(/\[PASS\]|PROVED \(|\[ALLOW\]/);
  });
});
