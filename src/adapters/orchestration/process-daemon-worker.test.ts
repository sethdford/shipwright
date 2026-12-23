import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { ProcessDaemonWorker } from "./process-daemon-worker";

const PROC_ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" };
let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

/** A `sw` that leaves the state file of a pipeline with this status, and a file of its own. */
async function start(status: string) {
  env = createTestEnv();
  const repo = join(env.root, "repo");
  const scripts = join(env.root, "scripts");
  for (const dir of [repo, scripts]) mkdirSync(dir);
  const state = `---\nstatus: ${status}\ncurrent_stage: merge\n---`;
  const script = `#!/bin/sh\nmkdir -p .claude\nprintf '%s' '${state}' > .claude/pipeline-state.md\ntouch work\n`;
  writeFileSync(join(scripts, "sw"), script, { mode: 0o755 });
  const runner = new BunProcessRunner();
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"],
  ]) {
    await runner.run({ argv: ["git", ...args], cwd: repo, env: PROC_ENV, timeoutMs: 20_000 });
  }
  const worker = new ProcessDaemonWorker(runner, repo, scripts, env.stateDir, PROC_ENV);
  const spec = {
    ...{ issue: 7, title: "t", template: "standard", baseBranch: "main", skipGates: false },
    ...{ model: "", effortLevel: "", fallbackModel: "", retryAttempt: 0 },
  };
  const spawned = await worker.spawnPipeline(spec);
  if (!spawned.ok) throw new Error(spawned.error.message);
  let polled = await worker.pollJob(spawned.value);
  while (polled.state === "running") {
    await Bun.sleep(10);
    polled = await worker.pollJob(spawned.value);
  }
  return { worker, spec, worktree: spawned.value.worktree, polled };
}

test("says at which stage a pipeline stopped for a person", async () => {
  const { polled } = await start("waiting_approval");
  expect(polled).toMatchObject({ state: "exited", exitCode: 0, waitingAt: "merge" });
});

test("a finished pipeline waits for nobody", async () => {
  expect((await start("complete")).polled).not.toHaveProperty("waitingAt");
});

test("an issue queued again starts over instead of on top of the run that waited", async () => {
  const { worker, spec, worktree } = await start("waiting_approval");
  writeFileSync(join(worktree, "left-over"), "");
  expect((await worker.spawnPipeline(spec)).ok).toBe(true);
  expect(existsSync(join(worktree, "left-over"))).toBe(false);
});

test("an approved run goes on in the worktree where it waited", async () => {
  const { worker, spec, worktree } = await start("waiting_approval");
  const waiting = [{ issue: 7, runId: "", stage: "merge", worktree }];
  expect(await worker.waitingRuns()).toEqual(waiting);
  writeFileSync(join(worktree, "left-over"), "");
  const script = '#!/bin/sh\nprintf "%s" "$2" > ran\n';
  writeFileSync(join(env?.root ?? "", "scripts", "sw"), script, { mode: 0o755 });
  const spawned = await worker.spawnPipeline({ ...spec, resume: true });
  if (!spawned.ok) throw new Error(spawned.error.message);
  while ((await worker.pollJob(spawned.value)).state === "running") await Bun.sleep(10);
  expect(existsSync(join(worktree, "left-over"))).toBe(true);
  expect(readFileSync(join(worktree, "ran"), "utf8")).toBe("resume");

  await worker.cleanupWorktree(worktree, "daemon/issue-7");
  expect(await worker.waitingRuns()).toEqual([]);
  expect((await worker.spawnPipeline({ ...spec, resume: true })).ok).toBe(false);
});

test("a new issue starts from origin's base, not from the copy that nobody pulled", async () => {
  const { worker, spec, worktree } = await start("complete");
  const runner = new BunProcessRunner();
  const root = env?.root ?? "";
  const git = async (cwd: string, ...args: string[]) => {
    const id = ["-c", "user.name=t", "-c", "user.email=t@t"];
    const r = await runner.run({ argv: ["git", ...id, ...args], cwd, env: PROC_ENV });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`);
  };
  const [repo, other] = [join(root, "repo"), join(root, "other")];
  await git(root, "clone", "-q", "--bare", repo, join(root, "origin.git"));
  await git(repo, "remote", "add", "origin", join(root, "origin.git"));
  await git(root, "clone", "-q", "-b", "main", join(root, "origin.git"), other);
  writeFileSync(join(other, "merged.ts"), "");
  await git(other, "add", "-A");
  await git(other, "commit", "-qm", "merged on GitHub");
  await git(other, "push", "-q", "origin", "main");

  await worker.cleanupWorktree(worktree, "daemon/issue-7");
  const next = await worker.spawnPipeline(spec);
  expect(next.ok && existsSync(join(next.value.worktree, "merged.ts"))).toBe(true);
});

test("a new daemon removes the worktree of an issue that an earlier one started", async () => {
  const { worker, worktree } = await start("complete");
  await worker.cleanupIssue(8);
  expect(existsSync(worktree)).toBe(true);
  await worker.cleanupIssue(7);
  expect(existsSync(worktree)).toBe(false);
});

test("a pipeline installs packages in a fresh worktree, and only restores them in a used one", async () => {
  const { worker, spec, worktree } = await start("complete");
  const script = '#!/bin/sh\nprintf "%s" "$SW_PREPARE_ENV" > told\n';
  writeFileSync(join(env?.root ?? "", "scripts", "sw"), script, { mode: 0o755 });
  const told = async () => {
    const spawned = await worker.spawnPipeline(spec);
    if (!spawned.ok) throw new Error(spawned.error.message);
    while ((await worker.pollJob(spawned.value)).state === "running") await Bun.sleep(10);
    return readFileSync(join(worktree, "told"), "utf8");
  };
  expect(await told()).toBe("restore");
  await worker.cleanupIssue(7);
  expect(await told()).toBe("full");
});
