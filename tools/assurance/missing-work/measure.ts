/**
 * Which forgotten work the checks notice. Takes the finished changes of Shipwright's own runs, takes one piece at a time out
 * again, and asks the type check and the change's own tests. Free: no model is asked.
 *
 *   bun tools/assurance/missing-work/measure.ts [--jobs 3] [--only 9458]
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { mutateLine } from "../../../src/contexts/quality/domain/mutation-line";
import { type Piece, piecesOf, without } from "./pieces";

const exec = promisify(execFile);
const ROOT = resolve(import.meta.dir, "../../..");
const TEST_MS = 60_000;

export interface Tried {
  readonly pull: number;
  readonly piece: string;
  /** Who noticed that the piece was gone. */
  readonly types: boolean;
  readonly tests: boolean;
  /** The tests before a merge also try wrong versions of single lines: do they try one in this piece? */
  readonly wrongLine: boolean;
}

export interface Results {
  readonly measured: string;
  /** Changes whose own tests do not pass today. */
  readonly left: readonly number[];
  readonly tried: readonly Tried[];
}

const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await exec("git", ["-C", cwd, ...args], { maxBuffer: 1 << 28 })).stdout;

async function passes(cwd: string, home: string, cmd: string, args: string[]): Promise<boolean> {
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, NO_COLOR: "1" };
  try {
    await exec(cmd, args, { cwd, env, timeout: TEST_MS, maxBuffer: 1 << 28 });
    return true;
  } catch {
    return false;
  }
}

interface Place {
  readonly tree: string;
  readonly home: string;
}

type Noticed = Pick<Tried, "types" | "tests">;

async function notices({ tree, home }: Place, tests: readonly string[]): Promise<Noticed> {
  const [types, pass] = await Promise.all([
    passes(tree, home, "node_modules/.bin/tsc", ["-p", "tsconfig.json"]),
    passes(tree, home, "bun", ["test", ...tests]),
  ]);
  return { types: !types, tests: !pass };
}

async function tryPiece(at: Place, piece: Piece, tests: readonly string[]): Promise<Noticed> {
  const path = join(at.tree, piece.file);
  const whole = await readFile(path, "utf8");
  await writeFile(path, without(whole, piece));
  try {
    return await notices(at, tests);
  } finally {
    await writeFile(path, whole);
  }
}

/** One change: every piece of it, or null when its tests do not pass as it is. */
async function tryChange(at: Place, pull: number, sha: string): Promise<Tried[] | null> {
  await git(at.tree, "checkout", "--quiet", "--force", "--detach", sha);
  const names = await git(at.tree, "diff", "--name-only", "--diff-filter=d", `${sha}^1`, sha);
  const tests = names
    .split("\n")
    .filter((f) => /\.test\.ts$/.test(f) && !f.startsWith("dashboard/"));
  const pieces = piecesOf(await git(at.tree, "diff", "-U0", "--no-renames", `${sha}^1`, sha));
  const whole = await notices(at, tests);
  if (tests.length === 0 || whole.types || whole.tests) return null;
  const tried: Tried[] = [];
  for (const piece of pieces) {
    const noticed = await tryPiece(at, piece, tests);
    const wrongLine = piece.after.some((line) => mutateLine(line) !== null);
    tried.push({ pull, piece: `${piece.file}:${piece.line}`, ...noticed, wrongLine });
  }
  return tried;
}

async function worker(todo: [number, string][], done: (pull: number, t: Tried[] | null) => void) {
  const home = await mkdtemp(join(tmpdir(), "missing-work-"));
  const tree = join(home, "tree");
  await git(ROOT, "worktree", "add", "--quiet", "--detach", tree, "HEAD");
  await symlink(join(ROOT, "node_modules"), join(tree, "node_modules"));
  try {
    for (let next = todo.shift(); next; next = todo.shift())
      done(next[0], await tryChange({ tree, home }, ...next));
  } finally {
    await git(ROOT, "worktree", "remove", "--force", tree);
    await rm(home, { recursive: true, force: true });
  }
}

const flag = (name: string): string | undefined => {
  const at = Bun.argv.indexOf(name);
  return at < 0 ? undefined : Bun.argv[at + 1];
};

if (import.meta.main) {
  const listed = (await readFile(join(import.meta.dir, "changes.txt"), "utf8"))
    .split("\n")
    .flatMap((line): [number, string][] => {
      const [pull, sha] = line.split(" ");
      return pull && sha && !pull.startsWith("#") ? [[Number(pull), sha]] : [];
    });
  const only = flag("--only");
  const todo = listed.filter(([pull]) => !only || pull === Number(only));
  const tried: Tried[] = [];
  const left: number[] = [];
  const workers = Array.from({ length: Number(flag("--jobs") ?? 3) }, () =>
    worker(todo, (pull, t) => {
      if (t) tried.push(...t);
      else left.push(pull);
      console.error(`#${pull}: ${t ? `${t.length} pieces` : "left out"}`);
    }),
  );
  await Promise.all(workers);
  const results = {
    measured: new Date().toISOString().slice(0, 10),
    left: left.toSorted((a, b) => a - b),
    tried,
  };
  const sorted = { ...results, tried: tried.sort((a, b) => a.pull - b.pull) };
  if (!only)
    await writeFile(join(import.meta.dir, "results.json"), `${JSON.stringify(sorted, null, 2)}\n`);
}
