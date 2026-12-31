import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { LoopGitPort } from "../../contexts/delivery";
import type { AdapterError, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { testEnv } from "../process/bash-command-runner";
import { runOrFail } from "../process/run-or-fail";
import { copyDependencies } from "./copy-dependencies";

const GIT_TIMEOUT_MS = 60_000;
/** As long as the change itself gets: a compiled project starts from nothing here. */
const TEST_TIMEOUT_MS = 1_800_000;

export function definedEnv(
  env: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export class GitLoopOps implements LoopGitPort {
  private readonly env: Readonly<Record<string, string>>;
  /** The base does not change during a loop, and building it again can take minutes. */
  private readonly baseRuns = new Map<string, string>();

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly gateScript?: string,
  ) {
    this.env = testEnv(env);
  }

  async isGitRepo(cwd: string): Promise<boolean> {
    const r = await this.git(cwd, ["rev-parse", "--is-inside-work-tree"]);
    return r.exitCode === 0 && r.stdout.trim() === "true";
  }

  async repoRoot(cwd: string): Promise<Result<string, AdapterError>> {
    const r = await this.git(cwd, ["rev-parse", "--show-toplevel"]);
    return r.exitCode === 0
      ? ok(r.stdout.trim())
      : err({ kind: "failed", message: r.stderr.trim() || `not a git repo: ${cwd}` });
  }

  async headSha(cwd: string): Promise<Result<string, AdapterError>> {
    const r = await this.git(cwd, ["rev-parse", "HEAD"]);
    return r.exitCode === 0
      ? ok(r.stdout.trim())
      : err({ kind: "failed", message: r.stderr.trim() || "failed to resolve HEAD" });
  }

  async diffStatInsertions(cwd: string, base = "HEAD"): Promise<number> {
    const r = await this.diffWithNewFiles(cwd, ["--shortstat", base]);
    if (r.exitCode !== 0) return 0;
    const ins = Number(/(?<!\d)(\d+)\s+insertion/.exec(r.stdout)?.[1] ?? 0);
    const del = Number(/(?<!\d)(\d+)\s+deletion/.exec(r.stdout)?.[1] ?? 0);
    return ins + del;
  }

  async diffText(cwd: string, base = "HEAD"): Promise<string> {
    const r = await this.diffWithNewFiles(cwd, [base]);
    return r.exitCode === 0 ? r.stdout : "";
  }

  async diffHash(cwd: string, base = "HEAD"): Promise<string> {
    const text = await this.diffText(cwd, base);
    const st = await this.statusShort(cwd);
    return createHash("sha256").update(`${text}\n${st}`).digest("hex").slice(0, 16);
  }

  async statusShort(cwd: string): Promise<string> {
    const r = await this.git(cwd, ["status", "--porcelain"]);
    return r.exitCode === 0 ? r.stdout.trim() : "";
  }

  async recentLog(cwd: string, count: number): Promise<string> {
    const r = await this.git(cwd, ["log", "-n", String(count), "--oneline"]);
    return r.exitCode === 0 ? r.stdout.trim() : "";
  }

  async commitCount(cwd: string, sinceSha: string): Promise<number> {
    const r = await this.git(cwd, ["rev-list", "--count", `${sinceSha}..HEAD`]);
    return r.exitCode === 0 ? Number(r.stdout.trim()) || 0 : 0;
  }

  async autoCommit(cwd: string, message: string): Promise<Result<boolean, AdapterError>> {
    const added = await this.git(cwd, ["add", "-A"]);
    if (added.exitCode !== 0) return err({ kind: "failed", message: added.stderr.trim() });
    const quiet = await this.git(cwd, ["diff", "--cached", "--quiet"]);
    if (quiet.exitCode === 0) return ok(false);
    const committed = await this.git(cwd, ["commit", "--no-verify", "-m", message]);
    if (committed.exitCode !== 0) {
      return err({ kind: "failed", message: committed.stderr.trim() || committed.stdout.trim() });
    }
    return ok(true);
  }

  async changedFileHashes(cwd: string, base = "HEAD"): Promise<Readonly<Record<string, string>>> {
    const diffNames = await this.git(cwd, ["diff", "--name-only", base]);
    const paths = new Set<string>();
    if (diffNames.exitCode === 0) {
      for (const line of diffNames.stdout.split("\n")) {
        const clean = line.trim();
        if (clean) paths.add(clean);
      }
    }
    const out: Record<string, string> = {};
    for (const rel of [...paths].slice(0, 24)) {
      const hashed = await this.git(cwd, ["hash-object", rel]);
      out[rel] = hashed.exitCode === 0 ? hashed.stdout.trim() : "__DELETED__";
    }
    return out;
  }

  async runBaseTests(
    cwd: string,
    baseSha: string,
    command: string,
    lockedTests: readonly string[] = [],
  ): Promise<string | null> {
    const key = JSON.stringify([cwd, baseSha, command, lockedTests]);
    const known = this.baseRuns.get(key);
    if (known !== undefined) return known;
    const wt = mkdtempSync(join(tmpdir(), "sw-loop-base-"));
    try {
      const add = await this.git(cwd, ["worktree", "add", "--detach", wt, baseSha]);
      if (add.exitCode !== 0) return null;
      await this.installedPackages(cwd, wt);
      await this.withoutLocked(wt, lockedTests);
      const argv = [...(this.gateScript ? ["bash", this.gateScript] : []), "bash", "-c", command];
      const r = await runOrFail(this.runner, {
        argv,
        cwd: wt,
        env: this.env,
        stdin: "",
        timeoutMs: TEST_TIMEOUT_MS,
      });
      if (r.timedOut) return null;
      this.baseRuns.set(key, `${r.stdout}\n${r.stderr}`);
      return `${r.stdout}\n${r.stderr}`;
    } finally {
      await this.git(cwd, ["worktree", "remove", "--force", wt]);
      rmSync(wt, { recursive: true, force: true });
    }
  }

  /**
   * Without the installed packages every test fails on the base, so no failure would look old. A project
   * of many packages has some in each of them, so all are copied; without the script, the top ones serve.
   */
  private async installedPackages(cwd: string, wt: string): Promise<void> {
    const lib = this.gateScript ? join(dirname(this.gateScript), "test-sandbox.sh") : "";
    if (existsSync(lib)) await copyDependencies(this.runner, lib, cwd, wt, this.env);
    for (const name of ["node_modules", ".venv"]) {
      const packages = join(cwd, name);
      if (existsSync(packages) && !existsSync(join(wt, name))) {
        symlinkSync(packages, join(wt, name));
      }
    }
  }

  /**
   * The locked acceptance tests are in the base already, and there they use what is not built yet. In a
   * compiled language that stops every other test too, and then no failure would look old.
   */
  private async withoutLocked(wt: string, lockedTests: readonly string[]): Promise<void> {
    for (const path of lockedTests) {
      const added = await this.git(wt, ["rev-list", "-1", "HEAD", "--", path]);
      const before = await this.git(wt, ["checkout", "-q", `${added.stdout.trim()}^`, "--", path]);
      if (before.exitCode !== 0) rmSync(join(wt, path), { force: true });
    }
  }

  /**
   * `git diff <base>` for the working tree, new files included: plain `git diff` leaves out what
   * `autoCommit` is about to add. Stages into a throwaway copy of the index, so the real one is
   * untouched. The loop's own files under `.claude/` are not the agent's work.
   */
  private async diffWithNewFiles(cwd: string, args: readonly string[]): Promise<ProcessResult> {
    const where = await this.git(cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ]);
    const dir = mkdtempSync(join(tmpdir(), "sw-loop-index-"));
    try {
      const index = join(dir, "index");
      const real = where.stdout.trim();
      if (where.exitCode === 0 && existsSync(real)) copyFileSync(real, index);
      const env = { GIT_INDEX_FILE: index };
      const top = await this.git(cwd, ["rev-parse", "--show-toplevel"]);
      const root = top.exitCode === 0 ? top.stdout.trim() : cwd;
      await this.git(root, ["add", "-u"], env);
      // A file git cannot add (a sandbox placeholder) is skipped; the rest still count.
      await this.git(root, ["add", "-A", "--ignore-errors", "--", ".", ":(exclude).claude"], env);
      return await this.git(cwd, ["diff", "--cached", ...args], env);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private git(
    cwd: string,
    args: readonly string[],
    extraEnv: Readonly<Record<string, string>> = {},
  ): Promise<ProcessResult> {
    return runOrFail(this.runner, {
      argv: [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-C",
        cwd,
        ...args,
      ],
      env: { ...this.env, ...extraEnv },
      timeoutMs: GIT_TIMEOUT_MS,
    });
  }
}
