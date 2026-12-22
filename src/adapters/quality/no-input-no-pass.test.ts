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
  test.each([
    "data verify",
    "migrate verify",
    "iac verify",
    "ops verify",
    "contract verify",
    "protocol verify",
    "zk verify",
    "runtime attest",
    "runtime watch --file query.ts",
    "mesh verify-handoff",
    "comply verify",
    "supply-chain verify",
    "data verify --file empty.json",
    "contract verify --base empty.json --head empty.json",
    "compose verify",
    "compose verify --file empty.json",
    "enclave verify-quote",
    "autopilot verify",
    "prove --cve query.ts",
    "prove --cve",
    "guard check --kind exec --target ls",
  ])("%s", async (command) => {
    const { exitCode, output } = await runCli(command.split(" "));
    expect(exitCode).not.toBe(0);
    expect(output).not.toMatch(/\[PASS\]|PROVED \(|\[ALLOW\]/);
  });

  test("guard check denies a command that wipes the system", async () => {
    const res = await runCli(["guard", "check", "--kind", "shell", "--target", "rm -rf /"]);
    expect(res.exitCode).toBe(2);
    expect(res.output).toContain("destructive-command");
  });
});
