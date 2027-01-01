import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import {
  type CountedSize,
  countedSize,
  MAX_DIFF_CHARS,
  type PipelineGitPort,
} from "../../contexts/delivery";
import type { AdapterError, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { isCommit, newestBase } from "../git/base-branch";
import { changedFileRows } from "../git/change-size";
import { testEnv } from "../process/bash-command-runner";
import { runOrFail } from "../process/run-or-fail";
import { pytestCmd } from "./python-tests";

const GIT_TIMEOUT_MS = 60_000;
/** Keeps a command line below what the system accepts. */
const PATHS_PER_CALL = 500;

function detectJsRunner(cwd: string): string {
  if (existsSync(join(cwd, "bun.lock")) || existsSync(join(cwd, "bun.lockb"))) return "bun";
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  return "npm";
}

/** The scripts of package.json; none when it is missing or cannot be read. */
function packageScripts(cwd: string): Readonly<Record<string, string>> {
  try {
    return JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).scripts ?? {};
  } catch {
    return {};
  }
}

/** A Deno config with no package.json; a package.json keeps its own answers. */
function isDenoProject(cwd: string): boolean {
  if (existsSync(join(cwd, "package.json"))) return false;
  return existsSync(join(cwd, "deno.json")) || existsSync(join(cwd, "deno.jsonc"));
}

function detectPythonFormatter(cwd: string): string {
  try {
    const text = readFileSync(join(cwd, "pyproject.toml"), "utf8");
    const tool = (name: string) =>
      existsSync(join(cwd, ".venv", "bin", name)) ? `.venv/bin/${name}` : name;
    if (text.includes("[tool.ruff")) return `${tool("ruff")} format .`;
    if (text.includes("[tool.black")) return `${tool("black")} .`;
  } catch {
    // no readable pyproject.toml
  }
  return "";
}

/** Maven or Gradle, through the project's own wrapper when it has one. Both go on after a failure. */
function jvmTestCmd(cwd: string): string {
  const has = (name: string) => existsSync(join(cwd, name));
  if (has("pom.xml")) return `${has("mvnw") ? "./mvnw" : "mvn"} -B -ntp --fail-at-end test`;
  if (!has("build.gradle") && !has("build.gradle.kts") && !has("settings.gradle.kts")) return "";
  return `${has("gradlew") ? "./gradlew" : "gradle"} --console=plain --continue test`;
}

const PYTHON_PROJECT = ["pytest.ini", "pyproject.toml", "setup.cfg", "tox.ini", "setup.py"];

export class GitPipelineOps implements PipelineGitPort {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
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

  async branchExists(cwd: string, branch: string): Promise<boolean> {
    return isCommit((args) => this.git(cwd, args), `refs/heads/${branch}`);
  }

  resolveBase(cwd: string, baseBranch: string): Promise<string | null> {
    return newestBase((args) => this.git(cwd, args), baseBranch);
  }

  async forkPoint(cwd: string, baseBranch: string): Promise<string | null> {
    const base = await this.resolveBase(cwd, baseBranch);
    if (!base) return null;
    const r = await this.git(cwd, ["merge-base", base, "HEAD"]);
    return r.exitCode === 0 ? r.stdout.trim() : null;
  }

  private async range(cwd: string, baseBranch: string): Promise<string> {
    return `${(await this.resolveBase(cwd, baseBranch)) ?? baseBranch}...HEAD`;
  }

  async diffStat(cwd: string, baseBranch: string): Promise<string> {
    const r = await this.git(cwd, ["diff", "--stat", await this.range(cwd, baseBranch)]);
    return r.exitCode === 0 ? r.stdout.trim() : "";
  }

  async diffText(cwd: string, baseBranch: string, maxChars = MAX_DIFF_CHARS): Promise<string> {
    const r = await this.git(cwd, ["diff", "--no-color", await this.range(cwd, baseBranch)]);
    return r.exitCode === 0 ? r.stdout.slice(0, maxChars) : "";
  }

  async countedSize(cwd: string, baseBranch: string): Promise<CountedSize | null> {
    const base = (await this.resolveBase(cwd, baseBranch)) ?? baseBranch;
    const git = (args: readonly string[], stdin?: string) => this.git(cwd, args, stdin);
    const rows = await changedFileRows(git, base, [`${base}...HEAD`]);
    return rows && countedSize(rows);
  }

  async changedFiles(cwd: string, baseBranch: string): Promise<readonly string[] | null> {
    const r = await this.git(cwd, [
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-status",
      "-z",
      await this.range(cwd, baseBranch),
    ]);
    if (r.exitCode !== 0) return null;
    // Each entry is a status and its path; a rename or a copy has the old and the new path.
    const tokens = r.stdout.split("\0");
    const paths = new Set<string>();
    for (let i = 0; i < tokens.length; i++) {
      const count = /^[RC]/.test(tokens[i] ?? "") ? 2 : 1;
      for (const path of tokens.slice(i + 1, i + 1 + count)) if (path) paths.add(path);
      i += count;
    }
    return [...paths];
  }

  async trackedFiles(cwd: string): Promise<readonly string[] | null> {
    const r = await this.git(cwd, ["ls-files", "-z"]);
    return r.exitCode === 0 ? r.stdout.split("\0").filter(Boolean) : null;
  }

  async detectFormatCmd(cwd: string): Promise<string> {
    if (packageScripts(cwd).format) return `${detectJsRunner(cwd)} run format`;
    if (isDenoProject(cwd)) return "deno fmt";
    if (existsSync(join(cwd, "Cargo.toml"))) return "cargo fmt";
    if (existsSync(join(cwd, "go.mod"))) return "gofmt -w .";
    return detectPythonFormatter(cwd);
  }

  async generatedFiles(cwd: string): Promise<readonly string[]> {
    const r = await this.git(cwd, ["ls-files", "-z", "--", ":(attr:linguist-generated)"]);
    return r.exitCode === 0 ? r.stdout.split("\0").filter(Boolean) : [];
  }

  async detectGenerateCmd(cwd: string): Promise<string> {
    if (!packageScripts(cwd).generate) return "";
    return (await this.generatedFiles(cwd)).length > 0 ? `${detectJsRunner(cwd)} run generate` : "";
  }

  async detectBuildCheckCmd(cwd: string): Promise<string> {
    return packageScripts(cwd)["check:build"] ? `${detectJsRunner(cwd)} run check:build` : "";
  }

  async detectTestRulesCmd(cwd: string): Promise<string> {
    return packageScripts(cwd)["arch:tests"] ? `${detectJsRunner(cwd)} run arch:tests` : "";
  }

  async detectTestCmd(cwd: string): Promise<string> {
    const pkgPath = join(cwd, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
          scripts?: Record<string, string>;
        };
        if (pkg.scripts?.test && !pkg.scripts.test.includes("no test specified")) {
          const pm = detectJsRunner(cwd);
          const cmd = pm === "bun" ? "bun run test" : `${pm} test`;
          return this.installed(pm) ? cmd : (await this.detectOtherTestCmd(cwd)) || cmd;
        }
      } catch {
        // fall through to other detectors
      }
    }
    return this.detectOtherTestCmd(cwd);
  }

  /** TypeScript's Go port has a package.json for its tools, and is tested on machines without npm. */
  private installed(program: string): boolean {
    return Bun.which(program, { PATH: this.env.PATH ?? process.env.PATH ?? "" }) !== null;
  }

  private async detectOtherTestCmd(cwd: string): Promise<string> {
    if (isDenoProject(cwd)) return "deno test";
    if (existsSync(join(cwd, "Cargo.toml"))) return "cargo test --no-fail-fast";
    if (existsSync(join(cwd, "go.mod"))) return "go test ./...";
    const jvm = jvmTestCmd(cwd);
    if (jvm) return jvm;
    if (PYTHON_PROJECT.some((f) => existsSync(join(cwd, f))))
      return pytestCmd(cwd, await this.sitePackages(cwd));
    if (existsSync(join(cwd, "Makefile"))) return "make test";
    return "";
  }

  /** Where the Python in the PATH keeps its packages. */
  private async sitePackages(cwd: string): Promise<readonly string[]> {
    const argv = ["python3", "-c", "import site; print('\\n'.join(site.getsitepackages()))"];
    const r = await runOrFail(this.runner, { argv, cwd, env: this.env, timeoutMs: 10_000 });
    return r.exitCode === 0 ? r.stdout.trim().split("\n") : [];
  }

  async filesUnlike(cwd: string, baseSha: string): Promise<readonly string[] | null> {
    const r = await this.git(cwd, ["diff", "--name-only", "-z", baseSha]);
    return r.exitCode === 0 ? r.stdout.split("\0").filter(Boolean) : null;
  }

  async countLike(cwd: string, files: readonly string[]): Promise<number> {
    const kinds = new Set(files.map((f) => `*${extname(f) || f}`));
    if (kinds.size === 0) return 0;
    const r = await this.git(cwd, ["ls-files", "-z", "--", ...kinds]);
    return r.exitCode === 0 ? r.stdout.split("\0").filter(Boolean).length : 0;
  }

  async putBack(cwd: string, files: readonly string[]): Promise<void> {
    for (let i = 0; i < files.length; i += PATHS_PER_CALL) {
      await this.git(cwd, ["checkout", "-q", "--", ...files.slice(i, i + PATHS_PER_CALL)]);
    }
  }

  private git(cwd: string, args: readonly string[], stdin?: string): Promise<ProcessResult> {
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
      env: this.env,
      timeoutMs: GIT_TIMEOUT_MS,
      ...(stdin === undefined ? {} : { stdin }),
    });
  }
}
