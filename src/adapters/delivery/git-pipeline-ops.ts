import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineGitPort } from "../../contexts/delivery";
import type { AdapterError, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { definedEnv } from "./git-loop-ops";

const GIT_TIMEOUT_MS = 60_000;

export class GitPipelineOps implements PipelineGitPort {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
  ) {
    this.env = definedEnv(env);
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

  async currentBranch(cwd: string): Promise<Result<string, AdapterError>> {
    const r = await this.git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    return r.exitCode === 0
      ? ok(r.stdout.trim())
      : err({ kind: "failed", message: r.stderr.trim() });
  }

  async headSha(cwd: string): Promise<Result<string, AdapterError>> {
    const r = await this.git(cwd, ["rev-parse", "HEAD"]);
    return r.exitCode === 0
      ? ok(r.stdout.trim())
      : err({ kind: "failed", message: r.stderr.trim() });
  }

  async checkoutNewBranch(cwd: string, branch: string): Promise<Result<void, AdapterError>> {
    const exists = await this.git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    const r =
      exists.exitCode === 0
        ? await this.git(cwd, ["checkout", branch])
        : await this.git(cwd, ["checkout", "-b", branch]);
    return r.exitCode === 0 ? ok(undefined) : err({ kind: "failed", message: r.stderr.trim() });
  }

  async checkoutBranch(cwd: string, branch: string): Promise<Result<void, AdapterError>> {
    const r = await this.git(cwd, ["checkout", branch]);
    return r.exitCode === 0 ? ok(undefined) : err({ kind: "failed", message: r.stderr.trim() });
  }

  async diffStat(cwd: string, baseBranch: string): Promise<string> {
    const r = await this.git(cwd, ["diff", "--stat", `${baseBranch}...HEAD`]);
    return r.exitCode === 0 ? r.stdout.trim() : "";
  }

  async detectTestCmd(cwd: string): Promise<string> {
    const pkgPath = join(cwd, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
          scripts?: Record<string, string>;
        };
        if (pkg.scripts?.test && !pkg.scripts.test.includes("no test specified")) return "npm test";
      } catch {
        // fall through to other detectors
      }
    }
    if (existsSync(join(cwd, "Cargo.toml"))) return "cargo test";
    if (existsSync(join(cwd, "go.mod"))) return "go test ./...";
    if (existsSync(join(cwd, "pytest.ini")) || existsSync(join(cwd, "pyproject.toml"))) {
      return "pytest";
    }
    if (existsSync(join(cwd, "Makefile"))) return "make test";
    return "";
  }

  private git(cwd: string, args: readonly string[]): Promise<ProcessResult> {
    return runOrFail(this.runner, {
      argv: ["git", "-C", cwd, ...args],
      env: this.env,
      timeoutMs: GIT_TIMEOUT_MS,
    });
  }
}
