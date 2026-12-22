import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import type { AgentWorktreePort } from "../../contexts/delivery";
import { byCodeUnit } from "../../shared/kernel/order";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Git + filesystem adapter for `shipwright worktree`. */
export class GitAgentWorktree implements AgentWorktreePort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly cwd: string,
  ) {}

  async repoRoot(): Promise<Result<string, AdapterError>> {
    const res = await this.runner.run({
      argv: ["git", "rev-parse", "--show-toplevel"],
      cwd: this.cwd,
    });
    const root = res.stdout.trim();
    if (res.exitCode !== 0 || !root) {
      return err({ kind: "not_found", message: "Not inside a git repository." });
    }
    return ok(root);
  }

  async listWorktreeDirs(worktreeDir: string): Promise<readonly string[]> {
    if (!isDir(worktreeDir)) return [];
    return readdirSync(worktreeDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort(byCodeUnit);
  }

  async dirExists(path: string): Promise<boolean> {
    return isDir(path);
  }

  async ensureDir(path: string): Promise<void> {
    mkdirSync(path, { recursive: true });
  }

  async ensureGitignore(repoRoot: string): Promise<boolean> {
    const file = join(repoRoot, ".gitignore");
    const content = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (/^\.worktrees\//m.test(content)) return false;
    const prefix = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
    appendFileSync(file, `${prefix}.worktrees/\n`, "utf8");
    return true;
  }

  async currentBranch(repoRoot: string): Promise<string> {
    const res = await this.runner.run({
      argv: ["git", "rev-parse", "--abbrev-ref", "HEAD"],
      cwd: repoRoot,
    });
    const name = res.stdout.trim();
    return res.exitCode === 0 && name ? name : "main";
  }

  async revCount(repoRoot: string, fromRef: string, toRef: string): Promise<number | null> {
    const res = await this.runner.run({
      argv: ["git", "rev-list", `${fromRef}..${toRef}`, "--count"],
      cwd: repoRoot,
    });
    if (res.exitCode !== 0) return null;
    const parsed = Number.parseInt(res.stdout.trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  async isDirty(worktreePath: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["git", "status", "--porcelain"],
      cwd: worktreePath,
    });
    return res.exitCode === 0 && res.stdout.trim().length > 0;
  }

  async verifyBranch(repoRoot: string, branch: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["git", "rev-parse", "--verify", branch],
      cwd: repoRoot,
    });
    return res.exitCode === 0;
  }

  async createBranch(repoRoot: string, branch: string): Promise<void> {
    await this.runner.run({ argv: ["git", "branch", branch, "HEAD"], cwd: repoRoot });
  }

  async addWorktree(
    repoRoot: string,
    worktreePath: string,
    branch: string,
  ): Promise<Result<void, AdapterError>> {
    const res = await this.runner.run({
      argv: ["git", "worktree", "add", worktreePath, branch],
      cwd: repoRoot,
    });
    if (res.exitCode !== 0) {
      return err({ kind: "failed", message: res.stderr.trim() || "git worktree add failed" });
    }
    return ok(undefined);
  }

  async syncWithMain(worktreePath: string): Promise<Result<void, AdapterError>> {
    await this.runner.run({ argv: ["git", "fetch", "origin", "main"], cwd: worktreePath });
    const res = await this.runner.run({
      argv: ["git", "merge", "origin/main", "--no-edit"],
      cwd: worktreePath,
    });
    if (res.exitCode !== 0) {
      return err({ kind: "failed", message: res.stderr.trim() || "merge conflict" });
    }
    return ok(undefined);
  }

  async mergeBranch(repoRoot: string, branch: string): Promise<Result<void, AdapterError>> {
    const res = await this.runner.run({
      argv: ["git", "merge", branch, "--no-edit"],
      cwd: repoRoot,
    });
    if (res.exitCode !== 0) {
      return err({ kind: "failed", message: res.stderr.trim() || "merge conflict" });
    }
    return ok(undefined);
  }

  async removeWorktreeGit(repoRoot: string, worktreePath: string): Promise<boolean> {
    const res = await this.runner.run({
      argv: ["git", "worktree", "remove", worktreePath, "--force"],
      cwd: repoRoot,
    });
    return res.exitCode === 0;
  }

  async forceRemoveDir(path: string): Promise<void> {
    rmSync(path, { recursive: true, force: true });
  }

  async pruneWorktrees(repoRoot: string): Promise<void> {
    await this.runner.run({ argv: ["git", "worktree", "prune"], cwd: repoRoot });
  }

  async deleteBranch(repoRoot: string, branch: string): Promise<void> {
    await this.runner.run({ argv: ["git", "branch", "-D", branch], cwd: repoRoot });
  }

  async dirSizeMb(path: string): Promise<number> {
    try {
      const res = await this.runner.run({ argv: ["du", "-sm", path] });
      const mb = Number.parseInt(res.stdout.trim().split(/\s+/)[0] ?? "0", 10);
      return Number.isFinite(mb) ? mb : 0;
    } catch {
      return 0;
    }
  }

  async removeDirIfEmpty(path: string): Promise<void> {
    try {
      rmdirSync(path);
    } catch {
      // Non-empty or missing: ignore.
    }
  }
}
