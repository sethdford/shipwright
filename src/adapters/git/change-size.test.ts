import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { changedFileRows, parseNumstatZ } from "./change-size";

const GIT_ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" };
let env: TestEnv;
let repo: string;

const git = (args: readonly string[], input = "") =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: repo,
    env: GIT_ENV,
    input,
    stdio: ["pipe", "pipe", "ignore"],
  }).toString();
const write = (path: string, text: string) => writeFileSync(join(repo, path), text);
const commit = () => {
  git(["add", "-A"]);
  git(["commit", "-qm", "x"]);
};
const run = async (args: readonly string[], stdin?: string) => {
  try {
    return { exitCode: 0, stdout: git(args, stdin), stderr: "", timedOut: false };
  } catch {
    return { exitCode: 1, stdout: "", stderr: "", timedOut: false };
  }
};
const rows = (base = "main") => changedFileRows(run, base, [`${base}...HEAD`]);

beforeEach(() => {
  env = createTestEnv();
  repo = join(env.root, "repo");
  mkdirSync(repo);
  git(["init", "-q", "-b", "main"]);
  write(".gitattributes", "ref*.md linguist-generated\nmade.ts linguist-generated=true\n");
  write("ref.md", "one\n");
  write("old.md", "1\n2\n3\n4\n5\n6\n7\n8\n");
  commit();
  git(["checkout", "-qb", "feat"]);
});
afterEach(() => env.cleanup());

test("the mark comes from the base branch, so a change can't mark its own files", async () => {
  write(".gitattributes", "*.md linguist-generated\n*.ts linguist-generated\n");
  write("ref.md", "two\n");
  write("prose.md", "hello\n");
  write("made.ts", "1\n");
  commit();
  const marked = ((await rows()) ?? []).filter((f) => f.generated).map((f) => f.path);
  expect(marked).toEqual(["ref.md"]);
});

test("a rename keeps both paths, and prose moved to a generated name stays unmarked", async () => {
  renameSync(join(repo, "old.md"), join(repo, "ref2.md"));
  commit();
  expect(await rows()).toEqual([{ oldPath: "old.md", path: "ref2.md", added: 0, deleted: 0 }]);
});

test("odd names and binary files", async () => {
  write("caf\u00e9 \t.md", "a\n");
  writeFileSync(join(repo, "b.bin"), new Uint8Array([0, 1, 2]));
  commit();
  expect(await rows()).toEqual([
    { path: "b.bin", added: null, deleted: null },
    { path: "caf\u00e9 \t.md", added: 1, deleted: 0 },
  ]);
  expect(parseNumstatZ("")).toEqual([]);
});

test("a git that fails says nothing, and one without --source marks nothing", async () => {
  expect(await rows("nope")).toBeNull();
  write("ref.md", "two\n");
  commit();
  const old = async (args: readonly string[], stdin?: string) =>
    args[0] === "check-attr"
      ? { exitCode: 129, stdout: "", stderr: "unknown option", timedOut: false }
      : run(args, stdin);
  expect(await changedFileRows(old, "main", ["main...HEAD"])).toEqual([
    { path: "ref.md", added: 1, deleted: 1 },
  ]);
});
