import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ProbeForkPort } from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { cowCopy } from "../env/cow-copy";
import { definedEnv } from "./git-loop-ops";

const GIT_TIMEOUT_MS = 60_000;
/** Installed packages, which git leaves out of a worktree. */
const PACKAGE_DIRS = ["node_modules", ".venv", "venv"];

/**
 * Creates a disposable detached git worktree fork of the candidate repository, mirrors
 * uncommitted/staged/untracked working-tree edits into it while keeping `baseRef` (S0)
 * readable via `git diff` / `git show`, runs the critic callback, and always cleans up.
 */
export class GitProbeForkAdapter implements ProbeForkPort {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    parentEnv: Readonly<Record<string, string | undefined>>,
  ) {
    this.env = definedEnv(parentEnv);
  }

  async withCandidateFork<T>(
    repoRoot: string,
    _baseRef: string,
    fn: (forkDir: string) => Promise<T>,
  ): Promise<Result<T, AdapterError>> {
    const tmpBase = mkdtempSync(join(tmpdir(), "sw-probe-fork-"));
    const forkDir = join(tmpBase, "wt");
    let addedWorktree = false;
    try {
      const add = await this.runner.run({
        argv: ["git", "-C", repoRoot, "worktree", "add", "--detach", "--force", forkDir, "HEAD"],
        env: this.env,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      if (add.exitCode !== 0) {
        return err({
          kind: "failed",
          message: `git worktree add failed: ${(add.stderr || add.stdout).trim()}`,
        });
      }
      addedWorktree = true;
      await this.mirrorWorkingTree(repoRoot, forkDir);
      await this.copyPackages(repoRoot, forkDir);
      const result = await fn(forkDir);
      return ok(result);
    } catch (cause) {
      return err({ kind: "failed", message: `probe fork failed: ${String(cause)}` });
    } finally {
      if (addedWorktree) {
        await this.runner
          .run({
            argv: ["git", "-C", repoRoot, "worktree", "remove", "--force", forkDir],
            env: this.env,
            timeoutMs: GIT_TIMEOUT_MS,
          })
          .catch(() => {});
      }
      rmSync(tmpBase, { recursive: true, force: true });
    }
  }

  /**
   * Without the packages no test or check of the project runs in the fork, and critics used up their
   * time on that (#9225, #9230, #9236). Copies, not links: a probe must not reach the candidate.
   */
  private async copyPackages(repoRoot: string, forkDir: string): Promise<void> {
    for (const name of PACKAGE_DIRS) {
      const src = join(repoRoot, name);
      const dst = join(forkDir, name);
      if (existsSync(src) && !existsSync(dst)) {
        await cowCopy(this.runner, process.platform, src, dst);
      }
    }
  }

  private async mirrorWorkingTree(repoRoot: string, forkDir: string): Promise<void> {
    const status = await this.runner.run({
      argv: ["git", "-C", repoRoot, "status", "--porcelain", "-z", "-uall"],
      env: this.env,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (status.exitCode !== 0 || !status.stdout) return;
    for (const entry of status.stdout.split("\0")) {
      if (entry.length < 4) continue;
      const code = entry.slice(0, 2);
      const rel = entry.slice(3);
      if (!rel || rel.startsWith(".claude/")) continue;
      const src = join(repoRoot, rel);
      const dst = join(forkDir, rel);
      if (code.includes("D") || !existsSync(src)) {
        rmSync(dst, { recursive: true, force: true });
      } else {
        mkdirSync(dirname(dst), { recursive: true });
        cpSync(src, dst, { recursive: true, force: true });
      }
    }
  }
}
