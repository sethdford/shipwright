import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gitIn, isolatedRunner } from "../../testing/git-fixture";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { ProcessPipelinePlace } from "./pipeline-place";

const before = process.cwd();
let env: TestEnv | undefined;
afterEach(async () => {
  process.chdir(before);
  await env?.cleanup();
  env = undefined;
});

async function project() {
  const world = await createTestEnv();
  env = world;
  const root = realpathSync(world.root);
  const repo = join(root, "calc");
  mkdirSync(repo);
  const runner = isolatedRunner(() => world);
  const git = (cwd: string, ...args: string[]) =>
    gitIn(runner, cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args);
  await git(repo, "init", "-qb", "main");
  writeFileSync(join(repo, "a.txt"), "one");
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "init");
  const swBin = join(root, "sw");
  writeFileSync(swBin, '#!/bin/sh\necho "ran $* in $(pwd)"\n');
  chmodSync(swBin, 0o755);
  const stateDir = join(root, "home", ".shipwright");
  const prepare = async (dir: string) => `packages for ${dir}`;
  const place = new ProcessPipelinePlace(runner, { env: { HOME: root }, stateDir, swBin, prepare });
  return { root, repo, git, place };
}

test("a run gets a checkout beside the person's folder, and its branch outlives it", async () => {
  const { root, repo, git, place } = await project();
  expect(place.enter(join(root, "nowhere")).ok).toBe(false);
  place.enter(root);
  expect((await place.ownCheckout("one")).ok).toBe(false);
  place.enter(repo);
  writeFileSync(join(repo, "a.txt"), "unfinished");
  const made = await place.ownCheckout("one");
  if (!made.ok) throw new Error(made.error.message);
  const { path, packages, remove } = made.value;
  expect(process.cwd()).toBe(path);
  expect(packages).toBe(`packages for ${path}`);
  expect(readFileSync("a.txt", "utf8")).toBe("one");
  await git(path, "checkout", "-qb", "feature");
  place.enter(repo);
  const again = await place.ownCheckout("one");
  expect(again).toMatchObject({ ok: false, error: { message: expect.stringContaining(path) } });
  expect((await remove()).ok).toBe(true);
  expect(existsSync(path)).toBe(false);
  expect(process.cwd()).toBe(repo);
  expect(await git(repo, "branch", "--list", "feature")).toBe("feature");
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("unfinished");
});

test("a background run writes to its log", async () => {
  const { repo, place } = await project();
  place.enter(repo);
  const { pid, logPath } = await place.inBackground(["pipeline", "start"], "pipeline-x");
  expect(pid).toBeGreaterThan(0);
  const log = () => (existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
  for (let i = 0; i < 100 && log() === ""; i++) await Bun.sleep(20);
  expect(log()).toBe(`ran pipeline start in ${repo}\n`);
});
