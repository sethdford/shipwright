/** One computer on which four runs already happened, and a way to run any command there. */
import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BunProcessRunner } from "../../src/adapters/process/bun-process-runner";
import { durabilitySession } from "../../src/adapters/state/build-durable-ports";
import type { JournalRow } from "../../src/shared/kernel/run-history";
import { FOUR_RUNS, storyRows } from "../../src/testing/run-story";
import { rustupEnv } from "../../src/testing/rustup-env";
import { createTestEnv } from "../../src/testing/test-env";
import { connectGithub, connectTmux } from "./connect";
import { SAMPLES } from "./samples";
import type { Setting } from "./stop";

/** Without an answer from GitHub, tmux, Claude or a network: a command must say so, not hang. */
const ABSENT = ["gh", "tmux", "claude", "curl", "launchctl", "systemctl", "ssh"];

const PROJECT: Readonly<Record<string, string>> = {
  "calc.ts": "export const add = (a: number, b: number): number => a + b;\n",
  "calc.test.ts":
    'import { expect, test } from "bun:test";\nimport { add } from "./calc";\n\ntest("add", () => {\n  expect(add(2, 3)).toBe(5);\n});\n',
  "package.json": '{ "name": "calc", "private": true, "scripts": { "test": "bun test" } }\n',
  "README.md": "# calc\n",
  "docs/adr/0001-use-bun.md": "# Use Bun\n\nStatus: accepted\n\nTests run with bun test.\n",
  ".gitignore": ".claude/\nsamples/\n",
  ...SAMPLES,
};

function makeRepo(cwd: string, env: Record<string, string>): void {
  // Not execFileSync: under Bun 1.2.19 it makes other children, of other worlds, never seem to end.
  const git = (...args: string[]) => {
    const { exitCode, stderr } = Bun.spawnSync(["git", ...args], { cwd, env });
    if (exitCode !== 0) throw new Error(`git ${args[0]}: ${stderr}`);
  };
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), text);
  };
  for (const [name, text] of Object.entries(PROJECT)) write(name, text);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "tour");
  git("config", "user.email", "tour@example.com");
  git("remote", "add", "origin", "https://github.com/acme/calc.git");
  git("add", ".");
  git("commit", "-q", "-m", "feat: a calculator");
  write(
    "calc.ts",
    `${PROJECT["calc.ts"]}export const reaches = (a: number, b: number) => a >= b;\n`,
  );
  git("commit", "-q", "-am", "feat: Add reaches (#1)");
}

/** Writes rows as they stand: the ports would stamp them with today's leases and times. */
async function seedJournal(
  env: Readonly<Record<string, string>>,
  file: string,
  rows: readonly JournalRow[],
): Promise<void> {
  const session = durabilitySession(env);
  await session.get().journal.read("daemon:events");
  session.close();
  const { Database } = await import("bun:sqlite");
  const db = new Database(file);
  const seqs = new Map<string, number>();
  const insert = db.query(
    "INSERT INTO journal_entries (run_id, seq, type, at, data) VALUES (?, ?, ?, ?, ?)",
  );
  for (const row of rows) {
    const seq = (seqs.get(row.run_id) ?? 0) + 1;
    seqs.set(row.run_id, seq);
    insert.run(row.run_id, seq, row.type, row.at, JSON.stringify(row.data));
  }
  db.close();
}

const DAY_MS = 86_400_000;

/**
 * An hour ago, but never before UTC midnight: the runs are today's spend at any hour, for budgets
 * count the day from UTC midnight. In the first hour of a day they start just after it.
 */
function storyStart(now = Date.now()): number {
  return Math.max(now - 3_600_000, now - (now % DAY_MS) + 1_000);
}

export interface Answer {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

const SW = join(import.meta.dir, "..", "..", "scripts", "sw");
const COVERED = join(import.meta.dir, "typed-with-coverage.ts");
/** Generous: on a busy CI machine `demo` proves for more than a minute. */
const TIMEOUT_MS = 180_000;
/** The exit code of a command that had to be stopped. */
export const STOPPED = -1;

const COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/**
 * Runs one command as a person would: the real `sw`. Its output goes to files, because a process that
 * it leaves running would keep a pipe open. It gets a process group of its own, which ends with it.
 */
async function typed(command: readonly string[], cwd: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "sw-tour-out-"));
  const paths = [join(dir, "out"), join(dir, "err")] as const;
  const [out, err] = [openSync(paths[0], "w"), openSync(paths[1], "w")];
  const [program = "", ...args] = command;
  const child = spawn(program, args, {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", out, err],
  });
  const endGroup = () => {
    try {
      process.kill(-(child.pid ?? 0), "SIGKILL");
    } catch {
      // Nothing is left of the group, as it should be.
    }
  };
  const limit = setTimeout(endGroup, TIMEOUT_MS);
  const code = await new Promise<number>((done) => {
    child.on("exit", (exitCode) => done(exitCode ?? STOPPED));
    child.on("error", () => done(STOPPED));
  });
  clearTimeout(limit);
  endGroup();
  closeSync(out);
  closeSync(err);
  const [said, complained] = paths.map((p) => readFileSync(p, "utf8").replace(COLOR, ""));
  rmSync(dir, { recursive: true });
  return { code, out: said ?? "", err: complained ?? "" };
}

/** Tells which lines of `src/` a command reached: gets an lcov report and where its paths start. */
export type OnCoverage = (lcov: string, from: string) => void;

/** The same command inside `bun test`, the only program that can report the lines it reached. */
async function typedWithCoverage(
  argv: readonly string[],
  cwd: string,
  env: Record<string, string>,
  onCoverage: OnCoverage,
): Promise<Answer> {
  const dir = mkdtempSync(join(tmpdir(), "sw-tour-lines-"));
  const flags = ["--coverage", "--coverage-reporter=lcov", `--coverage-dir=${dir}`];
  const command = [process.execPath, "test", ...flags, COVERED];
  const answer = await typed(command, cwd, { ...env, TOUR_ARGV: JSON.stringify(argv) });
  const report = join(dir, "lcov.info");
  if (existsSync(report)) onCoverage(readFileSync(report, "utf8"), cwd);
  rmSync(dir, { recursive: true });
  return answer;
}

export interface TourWorldOptions extends Setting {
  readonly runs?: typeof FOUR_RUNS;
  readonly onCoverage?: OnCoverage;
}

export async function createTourWorld(options: TourWorldOptions = {}) {
  const { runs = FOUR_RUNS, onCoverage } = options;
  const test = createTestEnv();
  const cwd = join(test.home, "code", "calc");
  const bin = join(test.home, "bin");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(bin);
  for (const tool of ABSENT) {
    writeFileSync(join(bin, tool), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, tool), 0o755);
  }
  const env: Record<string, string> = {
    ...Object.fromEntries((await rustupEnv(new BunProcessRunner())).map((v) => v.split("="))),
    ...(process.env.RUSTUP_TOOLCHAIN ? { RUSTUP_TOOLCHAIN: process.env.RUSTUP_TOOLCHAIN } : {}),
    HOME: test.home,
    PATH: `${bin}:${process.env.PATH}`,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    SHIPWRIGHT_STATE_DIR: test.stateDir,
  };
  makeRepo(cwd, env);
  await seedJournal(env, join(test.stateDir, "durability.db"), storyRows(runs, storyStart()));

  const connected = [
    ...(options.github ? [connectGithub(cwd, test.home, env)] : []),
    ...(options.tmux ? [connectTmux(cwd, test.home, env)] : []),
  ];

  const runWith = (more: Readonly<Record<string, string>>, ...argv: string[]): Promise<Answer> =>
    onCoverage
      ? typedWithCoverage(argv, cwd, { ...env, ...more }, onCoverage)
      : typed(["bash", SW, ...argv], cwd, { ...env, ...more });
  const run = (...argv: string[]) => runWith({}, ...argv);
  const close = () => {
    for (const disconnect of connected) disconnect();
    test.cleanup();
  };
  return { cwd, home: test.home, env, run, runWith, close };
}
export type TourWorld = Awaited<ReturnType<typeof createTourWorld>>;
