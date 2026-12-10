import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BenchTask } from "../../contexts/quality";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { buildBenchFactory } from "./bench-factory";
import { ProcessBenchGrader } from "./process-bench-grader";

let env: TestEnv;
let gitEnv: Record<string, string>;
const runner = new BunProcessRunner();

const TEST_PATH = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin";

beforeEach(() => {
  env = createTestEnv();
  gitEnv = {
    PATH: TEST_PATH,
    HOME: env.home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
});

afterEach(() => {
  env.cleanup();
});

async function makeRepo() {
  const dir = join(env.root, "repo");
  mkdirSync(dir, { recursive: true });
  const git = async (...args: string[]) => {
    const r = await runner.run({
      argv: ["git", ...args],
      cwd: dir,
      env: gitEnv,
      timeoutMs: 10_000,
    });
    expect(r.exitCode).toBe(0);
    return r.stdout.trim();
  };
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "t@t.invalid");
  await git("config", "user.name", "t");
  writeFileSync(join(dir, "app.txt"), "ok\n");
  await git("add", ".");
  await git("commit", "-q", "-m", "base");
  const base = await git("rev-parse", "HEAD");
  return { dir, base };
}

test("grader removes a directory placed at a hidden test path without throwing EISDIR (#8810)", async () => {
  const { dir, base } = await makeRepo();
  mkdirSync(join(dir, "tests", "check.sh"), { recursive: true });
  writeFileSync(join(dir, "tests", "check.sh", "decoy"), "x");
  const testPatch = [
    "diff --git a/tests/check.sh b/tests/check.sh",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/tests/check.sh",
    "@@ -0,0 +1 @@",
    "+exit 0",
    "",
  ].join("\n");
  const task: BenchTask = {
    id: "t-dir",
    suite: "holdout",
    repo: dir,
    baseCommit: base,
    problem: "p",
    setup: [],
    testPatch,
    testCommands: [["bash", "tests/check.sh"]],
    goldCommit: null,
    createdAt: null,
  };
  const r = await new ProcessBenchGrader(runner, gitEnv).grade(task, dir);
  expect(r).toEqual({ ok: true, value: { resolved: true, detail: "1 test command(s) passed" } });
});

test("grader refuses a hidden test path whose parent directory is a symlink (#8810)", async () => {
  const { dir, base } = await makeRepo();
  const outside = join(env.root, "outside");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "victim.txt"), "keep\n");
  symlinkSync(outside, join(dir, "tests"));
  const testPatch = [
    "diff --git a/tests/victim.txt b/tests/victim.txt",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/tests/victim.txt",
    "@@ -0,0 +1 @@",
    "+x",
    "",
  ].join("\n");
  const task: BenchTask = {
    id: "t-sym",
    suite: "holdout",
    repo: dir,
    baseCommit: base,
    problem: "p",
    setup: [],
    testPatch,
    testCommands: [["true"]],
    goldCommit: null,
    createdAt: null,
  };
  const r = await new ProcessBenchGrader(runner, gitEnv).grade(task, dir);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error.message).toMatch(/symlink/i);
  expect(existsSync(join(outside, "victim.txt"))).toBe(true);
});

test("buildBenchFactory uses unique mkdtemp work roots instead of a predictable uid path (#8810)", () => {
  const factory = buildBenchFactory(
    { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir, PATH: TEST_PATH },
    env.root,
  );
  const p1 = factory.ports(join(env.root, "out1"));
  const p2 = factory.ports(join(env.root, "out2"));
  const root1 = (p1.workspaces as unknown as { workRoot: string }).workRoot;
  const root2 = (p2.workspaces as unknown as { workRoot: string }).workRoot;
  try {
    expect(root1).not.toBe(root2);
    expect(root1).not.toBe(join(tmpdir(), `shipwright-bench-work-${process.getuid?.() ?? "user"}`));
    expect(statSync(root1).mode & 0o077).toBe(0);
    expect(statSync(root2).mode & 0o077).toBe(0);
  } finally {
    rmSync(root1, { recursive: true, force: true });
    rmSync(root2, { recursive: true, force: true });
  }
});
