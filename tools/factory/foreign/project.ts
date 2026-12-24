import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ForeignCase } from "./cases";

const CLONE_MS = 300_000;
const COMMAND_MS = 900_000;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 28,
    timeout: CLONE_MS,
  });

/**
 * The upstream repository, cloned once (into FOREIGN_CLONES, if set). It holds the fix, so it is kept
 * in the home folder, which the agent's sandbox hides, and not in the temporary folder.
 */
export function upstream(c: ForeignCase): string {
  const all = process.env.FOREIGN_CLONES ?? join(homedir(), ".cache", "sw-foreign-clones");
  const dir = join(all, c.repo.replace("/", "--"));
  mkdirSync(all, { recursive: true });
  if (!existsSync(join(dir, "HEAD"))) {
    git(all, "clone", "-q", "--bare", "--filter=blob:none", `https://github.com/${c.repo}`, dir);
  }
  if (!hasCommit(dir, c.fix)) git(dir, "fetch", "-q", "origin", c.fix);
  return dir;
}

function hasCommit(dir: string, sha: string): boolean {
  const env = { ...process.env, GIT_NO_LAZY_FETCH: "1" };
  return Bun.spawnSync(["git", "cat-file", "-e", sha], { cwd: dir, env }).exitCode === 0;
}

/** Its files at `ref`, with no history: nothing in them leads to the fix. */
export function filesAt(c: ForeignCase, ref: string, dir: string): void {
  mkdirSync(dir, { recursive: true });
  const tar = git(upstream(c), "archive", "--format=tar", ref);
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
}

/** The fix as its author wrote it, tests included. */
export const goldPatch = (c: ForeignCase): string =>
  git(upstream(c), "diff", "--no-color", "--no-ext-diff", `${c.fix}^`, c.fix).toString();

export interface Ran {
  readonly passed: boolean;
  readonly output: string;
}

export function runIn(
  dir: string,
  env: Readonly<Record<string, string>>,
  argv: readonly string[],
): Ran {
  const r = Bun.spawnSync([...argv], { cwd: dir, env: { ...env }, timeout: COMMAND_MS });
  return { passed: r.exitCode === 0, output: `${r.stdout.toString()}\n${r.stderr.toString()}` };
}

/** Makes a checkout ready, as its developer would; throws with the output when that fails. */
export function setUp(c: ForeignCase, dir: string, env: Readonly<Record<string, string>>): void {
  for (const argv of c.setup) {
    const r = runIn(dir, env, argv);
    if (!r.passed) throw new Error(`${c.name}: ${argv.join(" ")} failed\n${r.output.slice(-2000)}`);
  }
}

/** Runs the hidden tests on the code in `dir`; null when they pass, or else what they said. */
export function hiddenTestsFail(
  c: ForeignCase,
  dir: string,
  env: Readonly<Record<string, string>>,
): string | null {
  for (const file of c.tests) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), git(upstream(c), "show", `${c.fix}:${file}`));
  }
  setUp(c, dir, env);
  const r = runIn(dir, env, c.judge);
  return r.passed ? null : r.output.slice(-3000);
}

/** A case is fair when the hidden tests fail before the fix and pass after it. */
export function unfair(c: ForeignCase, env: Readonly<Record<string, string>>): string | null {
  const root = mkdtempSync(join(tmpdir(), "sw-foreign-check-"));
  try {
    filesAt(c, `${c.fix}^`, join(root, "before"));
    filesAt(c, c.fix, join(root, "after"));
    if (hiddenTestsFail(c, join(root, "before"), env) === null) {
      return "the hidden tests pass without the fix";
    }
    const after = hiddenTestsFail(c, join(root, "after"), env);
    return after && `the hidden tests fail with the fix:\n${after}`;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
