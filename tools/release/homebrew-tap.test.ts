import { expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestEnv } from "../../src/testing/test-env";

const SCRIPT = resolve(import.meta.dir, "../../scripts/ci/wait-for-homebrew-tap.sh");

/** Runs the wait with a `gh` that answers with this formula version, or fails when there is none. */
function waitFor(version: string, offered: string | null) {
  const env = createTestEnv();
  try {
    const gh = join(env.root, "gh");
    const answer = offered === null ? "exit 1" : `echo '  version "${offered}"'`;
    writeFileSync(gh, `#!/usr/bin/env bash\n${answer}\n`);
    chmodSync(gh, 0o755);
    const done = Bun.spawnSync(["bash", SCRIPT, version, "2", "0"], {
      env: { HOME: env.home, PATH: `${env.root}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { code: done.exitCode, text: `${done.stdout}${done.stderr}` };
  } finally {
    env.cleanup();
  }
}

test("it passes once the tap offers the released version", () => {
  expect(waitFor("20.0.1", "20.0.1").code).toBe(0);
});

test("a tap that stays behind, or cannot be read, fails the release", () => {
  const behind = waitFor("20.0.1", "2.2.1");
  expect(behind.code).toBe(1);
  expect(behind.text).toContain("still offers 2.2.1, not 20.0.1");
  expect(waitFor("20.0.1", null).code).toBe(1);
});
