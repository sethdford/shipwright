import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../src/testing/test-env";

const SCRIPT = join(import.meta.dir, "keep-results.sh");

/** What is kept of three changes: a clean one, one with the account's token and one with Pi's key. */
async function keep(keys: Readonly<Record<string, string>>) {
  const env = createTestEnv();
  const [jobs, out] = [join(env.root, "jobs"), join(env.root, "out")];
  const changes = { clean: "+x", token: "+the-token", key: "+the-key" };
  for (const [name, text] of Object.entries(changes)) {
    mkdirSync(join(jobs, name, "try", "agent"), { recursive: true });
    writeFileSync(join(jobs, name, "try", "agent", "change.patch"), text);
  }
  const run = Bun.spawn(["bash", SCRIPT, jobs, out], {
    env: { PATH: "/usr/bin:/bin", CLAUDE_CODE_OAUTH_TOKEN: "the-token", ...keys },
    stderr: "ignore",
  });
  const code = await run.exited;
  const kept = Object.keys(changes).filter((n) =>
    existsSync(join(out, n, "try/agent/change.patch")),
  );
  env.cleanup();
  return { code, kept };
}

test("a file with the account's token or Pi's key is never kept, and somebody has to look", async () => {
  expect(await keep({ BENCH_PI_API_KEY: "the-key" })).toEqual({ code: 1, kept: ["clean"] });
});

test("without a key for Pi only the token is looked for", async () => {
  expect(await keep({})).toEqual({ code: 1, kept: ["clean", "key"] });
  expect(await keep({ BENCH_PI_API_KEY: "" })).toMatchObject({ kept: ["clean", "key"] });
});
