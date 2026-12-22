import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BaseConflict, BaseMerge, BaseMergePort } from "../../contexts/delivery";
import type { AdapterError, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { fetchBase, type GitRun, isCommit, newestBase } from "../git/base-branch";
import { testEnv } from "../process/bash-command-runner";
import { runOrFail } from "../process/run-or-fail";

const TIMEOUT_MS = 120_000;
/** The three marker lines that git writes and a normal file does not hold (`=======` can be a heading). */
const MARKERS = "^(<{7}|[|]{7}|>{7})( |$)";
const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
/** Ends the message of a merge whose conflict an agent resolved, so that later runs can tell. */
const RESOLVED_MARK = "Shipwright-Conflict: resolved by an agent";
const AUTHOR = [
  "-c",
  "user.name=shipwright-pipeline",
  "-c",
  "user.email=pipeline@shipwright.local",
];

const failed = (r: ProcessResult, what: string) =>
  err<AdapterError>({ kind: "failed", message: `${what}: ${r.stderr.trim() || r.stdout.trim()}` });

/**
 * Merges the base into a branch with `git merge-tree`, which works on git objects alone. Only the
 * fetch sees the caller's credentials.
 */
export class GitBaseMerge implements BaseMergePort {
  private readonly scrubbed: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly env: Readonly<Record<string, string | undefined>>,
  ) {
    this.scrubbed = testEnv(env);
  }

  async merge(cwd: string, baseBranch: string): Promise<Result<BaseMerge, AdapterError>> {
    const fetched = await fetchBase(this.gitWithCredentials(cwd), baseBranch);
    if (!fetched.ok) return fetched;
    const git = this.git(cwd);
    const remote = `origin/${baseBranch}`;
    const label = (await isCommit(git, remote)) ? remote : baseBranch;
    const shas = await git(["rev-parse", "HEAD^{commit}", `${label}^{commit}`]);
    const [head, base] = shas.stdout.trim().split("\n");
    if (shas.exitCode !== 0 || !head || !base) return failed(shas, `no base branch ${baseBranch}`);
    if ((await git(["merge-base", "--is-ancestor", base, head])).exitCode === 0) {
      return ok({ kind: "current" });
    }
    if ((await git(["merge-base", "--is-ancestor", head, base])).exitCode === 0) {
      return ok({ kind: "clean", commit: base });
    }
    const flags = ["--write-tree", "--name-only", "--no-messages", "-z"];
    const style = ["-c", "merge.conflictStyle=diff3"];
    const merged = await git([...style, "merge-tree", ...flags, "HEAD", label]);
    if (merged.exitCode > 1 || merged.timedOut) return failed(merged, `cannot merge ${label}`);
    const [tree = "", ...names] = merged.stdout.split("\0");
    const commit = await this.commitTree(cwd, tree, head, base, `Merge ${label}`);
    if (!commit.ok) return commit;
    if (merged.exitCode === 0) return ok({ kind: "clean", commit: commit.value });
    const files = [...new Set(names.filter(Boolean))];
    const marked = await this.marked(cwd, commit.value, files);
    if (!marked.ok) return marked;
    const unmarked = files.filter((f) => !marked.value.has(f));
    return ok({ kind: "conflict", head, base, commit: commit.value, files, unmarked });
  }

  async advance(cwd: string, commit: string): Promise<Result<void, AdapterError>> {
    const r = await this.git(cwd)(["merge", "--quiet", "--ff-only", commit]);
    return r.exitCode === 0 ? ok(undefined) : failed(r, "cannot move the branch forward");
  }

  async openDraft(cwd: string, commit: string): Promise<Result<string, AdapterError>> {
    const parent = mkdtempSync(join(tmpdir(), "sw-merge-"));
    const draft = join(parent, "draft");
    const r = await this.git(cwd)(["worktree", "add", "--quiet", "--detach", draft, commit]);
    if (r.exitCode === 0) return ok(draft);
    rmSync(parent, { recursive: true, force: true });
    return failed(r, "cannot open a checkout for the merge");
  }

  async closeDraft(cwd: string, draft: string): Promise<void> {
    await this.git(cwd)(["worktree", "remove", "--force", draft]);
    rmSync(dirname(draft), { recursive: true, force: true });
    await this.git(cwd)(["worktree", "prune"]);
  }

  async seal(
    draft: string,
    conflict: BaseConflict,
    message: string,
  ): Promise<Result<string, AdapterError>> {
    const left = await this.marked(draft, "HEAD", conflict.files);
    if (!left.ok) return left;
    if (left.value.size > 0) {
      const list = [...left.value].join(", ");
      return err({ kind: "failed", message: `conflict markers are left in ${list}` });
    }
    const text = `${message}\n\n${RESOLVED_MARK}`;
    return this.commitTree(draft, "HEAD^{tree}", conflict.head, conflict.base, text);
  }

  async holdsResolvedConflict(cwd: string, baseBranch: string): Promise<boolean> {
    const git = this.git(cwd);
    const base = await newestBase(git, baseBranch);
    if (!base) return true;
    const find = ["--merges", "-1", "--format=%H", "--fixed-strings", `--grep=${RESOLVED_MARK}`];
    const r = await git(["log", ...find, `${base}..HEAD`, "--"]);
    return r.exitCode !== 0 || r.timedOut || r.stdout.trim() !== "";
  }

  /** Which of `files` hold a conflict marker line at `ref`. */
  private async marked(
    cwd: string,
    ref: string,
    files: readonly string[],
  ): Promise<Result<ReadonlySet<string>, AdapterError>> {
    const grep = ["--literal-pathspecs", "grep", "-z", "-l", "-I", "-E", MARKERS, ref, "--"];
    const r = await this.git(cwd)([...grep, ...files]);
    if (r.exitCode > 1 || r.timedOut) return failed(r, "cannot look for conflict markers");
    const names = r.stdout.split("\0").filter(Boolean);
    return ok(new Set(names.map((n) => n.slice(ref.length + 1))));
  }

  private async commitTree(
    cwd: string,
    tree: string,
    head: string,
    base: string,
    message: string,
  ): Promise<Result<string, AdapterError>> {
    const args = [...AUTHOR, "commit-tree", tree, "-p", head, "-p", base, "-m", message];
    const r = await this.git(cwd)(args);
    return r.exitCode === 0 ? ok(r.stdout.trim()) : failed(r, "cannot commit the merge");
  }

  private git(cwd: string): GitRun {
    return this.run(cwd, this.scrubbed);
  }

  private gitWithCredentials(cwd: string): GitRun {
    const env = Object.entries(this.env).filter((e): e is [string, string] => e[1] !== undefined);
    return this.run(cwd, { ...Object.fromEntries(env), GIT_TERMINAL_PROMPT: "0" });
  }

  private run(cwd: string, env: Readonly<Record<string, string>>): GitRun {
    return (args) =>
      runOrFail(this.runner, {
        argv: ["git", ...SAFE, "-C", cwd, ...args],
        env,
        timeoutMs: TIMEOUT_MS,
      });
  }
}
