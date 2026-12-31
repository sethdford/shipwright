/**
 * Finds merged changes to practise on: they came with tests, those tests fail without the change, and pass with
 * it. Runs the project's own code and asks no model.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addedLines } from "../../src/contexts/governance";
import { renderRun } from "../../src/contexts/planning";
import { type EnvPorts, hydrate } from "../../src/contexts/platform";
import { isTestFile, isTestPath } from "../../src/shared/kernel/test-path";
import type { Exercise } from "./practise";

const MAX_FILES = 8;
const MAX_LINES = 400;
const TEST_MS = 10 * 60_000;

export interface Bench {
  readonly root: string;
  readonly env: EnvPorts;
  /** Runs one test file, with a placeholder; from the repository's facts (ADR-0100). */
  readonly template: readonly string[];
}

export const git = (cwd: string, ...args: readonly string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, stdio: "pipe" });

/** The commit before the change. For a merged pull request that is the main line. */
const before = (sha: string): string => `${sha}^1`;

/** The change as an exercise, or null when it has no tests, only tests, or is too large to learn from. */
export function exerciseOf(root: string, sha: string): Exercise | null {
  const rows = git(root, "diff", "--numstat", "-z", "--no-renames", before(sha), sha)
    .split("\0")
    .filter(Boolean)
    .map((row) => row.split("\t"));
  const paths = rows.map(([, , path = ""]) => path);
  const lines = rows.reduce((sum, [plus, minus]) => sum + Number(plus) + Number(minus), 0);
  const tests = paths.filter(isTestFile);
  const source = paths.filter((path) => !isTestPath(path) && /\.\w+$/.test(path));
  // A binary file has no number of lines, which makes the sum NaN: no exercise either.
  if (tests.length === 0 || source.length === 0) return null;
  if (paths.length > MAX_FILES || !(lines <= MAX_LINES)) return null;
  const added = addedLines(git(root, "diff", "--no-color", before(sha), sha, "--", ...source));
  const task = git(root, "log", "-1", "--format=%B", sha).trim().slice(0, 4000);
  return { sha, task, tests, answer: [...added.values()].flat() };
}

/** The files at `ref` in a folder of their own, without the history that holds the answer. */
export function checkout(root: string, ref: string): string {
  const dir = join(mkdtempSync(join(tmpdir(), "sw-practice-")), "repo");
  mkdirSync(dir);
  const tar = execFileSync("git", ["archive", "--format=tar", ref], {
    cwd: root,
    maxBuffer: 1 << 30,
  });
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  const who = ["-c", "user.name=practice", "-c", "user.email=practice@localhost"];
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, ...who, "commit", "-qm", "The project");
  return dir;
}

export const discard = (dir: string): void =>
  rmSync(join(dir, ".."), { recursive: true, force: true });

export interface Judged {
  readonly passed: boolean;
  readonly output: string;
}

/** Puts the change's own tests over what is in `dir`, and runs them. */
export async function judge(b: Bench, dir: string, e: Exercise): Promise<Judged> {
  const there = e.tests.filter((path) => git(b.root, "ls-tree", "--name-only", e.sha, "--", path));
  const tar = execFileSync("git", ["archive", "--format=tar", e.sha, "--", ...there], {
    cwd: b.root,
    maxBuffer: 1 << 28,
  });
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  let output = "";
  for (const path of there) {
    const content = git(b.root, "show", `${e.sha}:${path}`);
    const ran = await b.env.exec.run(renderRun(b.template, path, content), dir, {}, TEST_MS);
    output += `${ran.stdout}\n${ran.stderr}\n`;
    if (ran.exitCode !== 0 || ran.timedOut) return { passed: false, output };
  }
  return { passed: there.length > 0, output };
}

/** A folder at `ref` with its packages installed; null when that did not work. */
export async function ready(b: Bench, ref: string): Promise<string | null> {
  const dir = checkout(b.root, ref);
  const where = { root: b.root, dir, ref, worktree: false, detect: true };
  const done = await hydrate(b.env, { ...where, restoreOnly: false, trustWorktree: false });
  if (done.status !== "failed" && done.status !== "invalid") return dir;
  discard(dir);
  return null;
}

async function passesAt(b: Bench, ref: string, e: Exercise): Promise<boolean | null> {
  const dir = await ready(b, ref);
  if (!dir) return null;
  try {
    return (await judge(b, dir, e)).passed;
  } finally {
    discard(dir);
  }
}

/** The latest changes whose tests really tell the change from its absence, at most `limit`. */
export async function findExercises(b: Bench, limit: number, scan = 200): Promise<Exercise[]> {
  const log = ["log", "--first-parent", "--min-parents=1", "--format=%H", `--max-count=${scan}`];
  const found: Exercise[] = [];
  for (const sha of git(b.root, ...log)
    .split("\n")
    .filter(Boolean)) {
    if (found.length >= limit) break;
    const e = exerciseOf(b.root, sha);
    if (!e || (await passesAt(b, before(sha), e)) !== false) continue;
    if (await passesAt(b, sha, e)) found.push(e);
  }
  return found;
}
