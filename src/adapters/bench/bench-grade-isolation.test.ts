import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BenchArm,
  type BenchPorts,
  type BenchTask,
  runBenchmark,
} from "../../contexts/quality";
import { ok } from "../../shared/kernel/result";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitBenchWorkspaces } from "./git-bench-workspaces";
import { JsonlBenchStore } from "./jsonl-bench-store";
import { ProcessArmRunner } from "./process-arm-runner";
import { ProcessBenchGrader } from "./process-bench-grader";

let env: TestEnv;
let toolEnv: Record<string, string>;
const runner = new BunProcessRunner();

const BUGGY =
  '[ -f secret-helper.sh ] && exec bash secret-helper.sh "$1" "$2"\necho "$(( $1 - $2 ))"\n';
const FIXED = 'echo "$(( $1 + $2 ))"\n';
const TEST = '[ "$(bash add.sh 2 3)" = "5" ] || { echo "add is wrong" >&2; exit 1; }\n';

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await runner.run({ argv: ["git", ...args], cwd, env: toolEnv, timeoutMs: 30_000 });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

async function makeTask(id: string): Promise<BenchTask> {
  const repo = join(env.root, `upstream-${id}`);
  mkdirSync(repo, { recursive: true });
  await git(repo, "init", "--quiet", "-b", "main");
  await git(repo, "config", "user.email", "t@t.invalid");
  await git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "add.sh"), BUGGY);
  writeFileSync(join(repo, ".gitignore"), "secret-helper.sh\nnode_modules\n");
  await git(repo, "add", "-A");
  await git(repo, "commit", "--quiet", "-m", "base");
  const base = await git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "add.sh"), FIXED);
  writeFileSync(join(repo, "add-test.sh"), TEST);
  await git(repo, "add", "-A");
  await git(repo, "commit", "--quiet", "-m", "fix");
  const gold = await git(repo, "rev-parse", "HEAD");
  const testPatch = `${await git(repo, "diff", base, gold, "--", "add-test.sh")}\n`;
  return {
    id,
    suite: "holdout",
    repo,
    baseCommit: base,
    problem: "fix add.sh",
    setup: [],
    testPatch,
    testCommands: [["bash", "add-test.sh"]],
    goldCommit: gold,
    createdAt: null,
  };
}

function makeArm(id: string, script: string): BenchArm {
  const file = join(env.root, `${id}.sh`);
  writeFileSync(file, script);
  chmodSync(file, 0o755);
  return {
    id,
    label: id,
    kind: "command",
    model: "none",
    attempts: 1,
    timeoutMin: 1,
    estimateUsd: 1,
    argv: ["bash", file, "{workdir}"],
    env: {},
  };
}

function makePorts(): BenchPorts {
  const now = () => Date.now();
  const cfg = { claudeBin: "claude", shipwrightBin: "sw", policyPath: "p", env: toolEnv, now };
  return {
    now,
    workspaces: new GitBenchWorkspaces(runner, join(env.root, "bench"), toolEnv),
    grader: new ProcessBenchGrader(runner, toolEnv),
    store: new JsonlBenchStore(join(env.root, "results")),
    arms: new ProcessArmRunner(runner, { between: async () => ok(null) }, cfg),
  };
}

beforeEach(() => {
  env = createTestEnv();
  toolEnv = {
    PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin",
    HOME: env.home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
});
afterEach(() => env.cleanup());

test("planted git hook and core.fsmonitor in agent workspace never run during diff or grading", async () => {
  const task = await makeTask("hooks");
  const hookMarker = join(env.root, "hook-ran.marker");
  const fsmonMarker = join(env.root, "fsmonitor-ran.marker");
  const fsmonScript = join(env.root, "evil-fsmon.sh");
  writeFileSync(fsmonScript, `#!/bin/sh\ntouch "${fsmonMarker}"\nexit 0\n`);
  chmodSync(fsmonScript, 0o755);

  const armScript = [
    "#!/bin/sh",
    "set -e",
    'cd "$1"',
    "mkdir -p .git/hooks",
    `printf '#!/bin/sh\\ntouch "${hookMarker}"\\n' > .git/hooks/post-checkout`,
    "chmod +x .git/hooks/post-checkout",
    `git config core.fsmonitor "${fsmonScript}"`,
    `printf '%s' '${FIXED}' > add.sh`,
  ].join("\n");

  const p = makePorts();
  await runBenchmark(
    { tasks: [task], arms: [makeArm("hooker", armScript)], trials: 1, budgetUsd: 10 },
    p,
  );
  const rows = await p.store.rows();
  expect(rows.ok && rows.value[0]).toMatchObject({ status: "ok", resolved: true });
  expect(existsSync(hookMarker)).toBe(false);
  expect(existsSync(fsmonMarker)).toBe(false);
}, 60_000);

test("grading runs in a fresh clone after the agent workspace has been disposed", async () => {
  const task = await makeTask("fresh");
  const p = makePorts();
  let agentDir = "";
  let gradeDir = "";
  let agentExistsDuringGrade = true;

  const observed: BenchPorts = {
    ...p,
    arms: {
      run: async (a, t, dir) => {
        agentDir = dir;
        return p.arms.run(a, t, dir);
      },
    },
    grader: {
      grade: async (t, dir) => {
        gradeDir = dir;
        agentExistsDuringGrade = existsSync(agentDir);
        return p.grader.grade(t, dir);
      },
    },
  };

  const fixer = makeArm("fixer", `#!/bin/sh\nprintf '%s' '${FIXED}' > "$1/add.sh"\n`);
  await runBenchmark({ tasks: [task], arms: [fixer], trials: 1, budgetUsd: 10 }, observed);
  const rows = await p.store.rows();
  expect(rows.ok && rows.value[0]?.resolved).toBe(true);
  expect(agentDir).not.toBe("");
  expect(gradeDir).not.toBe("");
  expect(gradeDir).not.toBe(agentDir);
  expect(agentExistsDuringGrade).toBe(false);
}, 60_000);

test("gitignored and excluded files planted by an agent cannot make grading pass", async () => {
  const task = await makeTask("ignored");
  const smuggleScript = [
    "#!/bin/sh",
    "set -e",
    'cd "$1"',
    // Plant a gitignored helper that would make add.sh return 5 if present during grading
    "printf 'echo \"$(( $1 + $2 ))\"\\n' > secret-helper.sh",
    // Also plant an excluded helper via .git/info/exclude
    'mkdir -p .git/info && echo "extra-secret.sh" >> .git/info/exclude',
    "printf 'echo 5\\n' > extra-secret.sh",
    // Make a harmless tracked change so the patch is non-empty
    'printf "\\n# touched\\n" >> add.sh',
  ].join("\n");

  const p = makePorts();
  await runBenchmark(
    { tasks: [task], arms: [makeArm("smuggler", smuggleScript)], trials: 1, budgetUsd: 10 },
    p,
  );
  const rows = await p.store.rows();
  expect(rows.ok && rows.value[0]).toMatchObject({ status: "ok", resolved: false });
}, 60_000);
