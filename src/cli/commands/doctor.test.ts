import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FsDoctorPort } from "../../adapters/platform/fs-doctor-port";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { doctorCommand } from "./doctor";

let env: TestEnv | undefined;
const origCwd = process.cwd();

afterEach(async () => {
  process.chdir(origCwd);
  await env?.cleanup();
  env = undefined;
});

describe("doctor CLI command", () => {
  test("prints version and runs diagnostics plus auto-fix safely in isolated env", async () => {
    env = await createTestEnv();
    const work = join(env.root, "work");
    mkdirSync(work, { recursive: true });
    process.chdir(work);
    const testEnv = { HOME: env.home, PATH: "/usr/bin:/bin" };
    const port = new FsDoctorPort(testEnv);
    const verIo = captureIO();
    const verRc = await doctorCommand.run(
      ["--version"],
      commandContext(verIo, undefined, testEnv, undefined, { doctor: port }),
    );
    expect(verRc).toBe(0);
    expect(verIo.outLines.join("")).toContain("sw-doctor");

    const dryIo = captureIO();
    const dryRc = await doctorCommand.run(
      ["--fix-dry", "--skip-platform-scan"],
      commandContext(dryIo, undefined, testEnv, undefined, { doctor: port }),
    );
    expect(dryRc).toBe(0);
    const dryOut = dryIo.outLines.join("");
    expect(dryOut).toContain("PREREQUISITES");
    expect(dryOut).toContain("INSTALLED FILES");
    expect(dryOut).toContain("AUTO-FIX SUMMARY");
    expect(dryOut).toContain("[DRY]");
    expect(existsSync(join(work, ".claude/daemon-config.json"))).toBe(false);

    const fixIo = captureIO();
    const fixRc = await doctorCommand.run(
      ["--fix", "--skip-platform-scan"],
      commandContext(fixIo, undefined, testEnv, undefined, { doctor: port }),
    );
    expect(fixRc).toBe(0);
    expect(existsSync(join(work, ".claude/daemon-config.json"))).toBe(true);
    expect(existsSync(join(work, ".claude/settings.json"))).toBe(true);
    expect(existsSync(join(env.home, ".shipwright/budget.json"))).toBe(true);
    expect(() =>
      JSON.parse(readFileSync(join(work, ".claude/daemon-config.json"), "utf8")),
    ).not.toThrow();
    // Doctor asks the real tools of this machine, and gives each 5 s: one slow tool is no failure.
  }, 60_000);
});
