import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../src/testing/test-env";
import { startFakeGithub } from "./fake-github";
import { FakeGitRemote } from "./git-remote";

let env: TestEnv;
let github: ReturnType<typeof startFakeGithub>;
let git: FakeGitRemote;
let work: string;

const run = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: work,
    stdio: "pipe",
  });
const gh = async (...args: string[]) => {
  const p = Bun.spawn([join(env.root, "bin", "gh"), ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, error] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  return { out: out.trim(), error, code: await p.exited };
};

/** A branch from the first commit that sets a.txt to `text`, pushed, with a pull request. */
async function openPull(branch: string, text: string, body: string) {
  run("checkout", "-q", "-B", branch, "first");
  writeFileSync(join(work, "a.txt"), text);
  run("commit", "-qam", branch);
  run("push", "-q", "origin", branch);
  await gh("pr", "create", "--head", branch, "--base", "main", "--title", branch, "--body", body);
}

beforeEach(() => {
  env = createTestEnv();
  work = join(env.root, "work");
  mkdirSync(work);
  run("init", "-q", "-b", "main");
  writeFileSync(join(work, "a.txt"), "one\n");
  run("add", ".");
  run("commit", "-qm", "first");
  run("tag", "first");
  const bare = join(env.root, "origin.git");
  run("clone", "-q", "--bare", work, bare);
  run("remote", "add", "origin", bare);
  git = new FakeGitRemote(bare);
  github = startFakeGithub(join(env.root, "bin"), git);
});
afterEach(() => {
  github.stop();
  env.cleanup();
});

test("a merge squashes the branch onto main and closes the issue it names", async () => {
  github.store.createIssue({ title: "Say two", body: "", labels: ["shipwright"] });
  await openPull("two", "two\n", "Closes #1");
  const merged = await gh("pr", "merge", "2", "--squash", "--delete-branch");
  expect(merged.code).toBe(0);
  expect(git.read("main", "a.txt")).toBe("two");
  expect(git.head("two")).toBeNull();
  expect(git.newOnMain()).toHaveLength(1);
  expect(github.store.getIssue(1)?.state).toBe("closed");
});

test("a pull request that conflicts with main says so and cannot be merged", async () => {
  await openPull("two", "two\n", "");
  await openPull("three", "three\n", "");
  const conflicts = async () =>
    JSON.parse((await gh("api", "repos/acme/calc/pulls/2")).out).conflicts;
  expect(await conflicts()).toBe(false);
  await gh("pr", "merge", "1", "--squash");
  expect(await conflicts()).toBe(true);
  const asRead = await gh("api", "-X", "GET", "repos/acme/calc/pulls/2");
  expect(JSON.parse(asRead.out).conflicts).toBe(true);
  const refused = await gh("pr", "merge", "2", "--squash");
  expect(refused.error).toContain("not mergeable");
  expect(git.newOnMain()).toHaveLength(1);
});

test("a merge pinned to an old commit is refused", async () => {
  await openPull("two", "two\n", "");
  const refused = await gh("pr", "merge", "1", "--squash", "--match-head-commit", "0".repeat(40));
  expect(refused.code).not.toBe(0);
  expect(git.newOnMain()).toEqual([]);
});

test("labels change like on GitHub, and an unknown field is an error", async () => {
  github.store.createIssue({ title: "Label me", body: "", labels: ["shipwright"] });
  const flags = ["--remove-label", "shipwright", "--add-label", "in-progress"];
  const refused = await gh("issue", "edit", "1", ...flags);
  expect(refused.error).toContain("'in-progress' not found");
  await gh("label", "create", "in-progress");
  await gh("issue", "edit", "1", ...flags);
  const labels = await gh("issue", "view", "1", "--json", "labels", "--jq", ".labels[].name");
  expect(labels.out).toBe("in-progress");
  expect((await gh("issue", "view", "1", "--json", "nope")).error).toContain("Unknown JSON field");
});
