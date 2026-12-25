import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { createTestEnv } from "../../src/testing/test-env";

// The budget gate on GitHub counts what earlier runs spent, so it must have read their history.
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const ACTION = join(REPO, ".github/actions/safety-gates/action.yml");
const steps: { name?: string; run?: string }[] = parse(readFileSync(ACTION, "utf8")).runs.steps;
const at = (name: string) => steps.findIndex((s) => s.name === name);

test("the history is restored before the gates are asked", () => {
  expect(at("Restore what earlier runs spent")).toBeGreaterThan(-1);
  expect(at("Restore what earlier runs spent")).toBeLessThan(at("Check the dispatch gates"));
});

test.each([
  [
    "was read",
    'mkdir -p "$HOME/.shipwright/gates" && touch "$HOME/.shipwright/gates/.restored"',
    0,
  ],
  ["could not be read", "echo warning", 1],
])("a history that %s decides whether the gates are asked", (_case, restore, code) => {
  const env = createTestEnv();
  try {
    const dir = join(env.home, "repo");
    mkdirSync(join(dir, "scripts/ci"), { recursive: true });
    writeFileSync(join(dir, "scripts/ci/state-sync.sh"), `#!/usr/bin/env bash\n${restore}\n`, {
      mode: 0o755,
    });
    const r = Bun.spawnSync(
      ["bash", "-e", "-c", steps[at("Restore what earlier runs spent")]?.run ?? ""],
      {
        cwd: dir,
        env: { PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin", HOME: env.home },
      },
    );
    expect(r.exitCode).toBe(code);
  } finally {
    env.cleanup();
  }
});
