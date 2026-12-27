import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import type { AcceptanceWorkspace } from "../../contexts/planning";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";

const TIMEOUT_MS = 60_000;
/** Untracked files larger than this are listed as added without their content. */
const UNTRACKED_BYTES = 200_000;
/** What tools make or install, at any depth. A tool run rewrites it, and none of it reaches the branch. */
const MADE_BY_TOOLS = [
  "node_modules",
  ".venv",
  "venv",
  "target",
  "dist",
  "build",
  ".cache",
  "coverage",
  "__pycache__",
  ".pytest_cache",
];
/** `*` crosses folders here, but `x/node_modules` alone would not cover the files in it. */
const IGNORED_EXCLUDES = MADE_BY_TOOLS.flatMap((d) => [`:(exclude)${d}`, `:(exclude)*/${d}/*`]);

/** The acceptance tests' repository, through git and the filesystem. Every path stays under `root`. */
export class GitAcceptanceWorkspace implements AcceptanceWorkspace {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly root: string,
  ) {}

  async readText(path: string): Promise<Result<string, AdapterError>> {
    const abs = this.inside(path);
    if (!abs.ok) return abs;
    try {
      return ok(await readFile(abs.value, "utf8"));
    } catch (cause) {
      const missing = (cause as { code?: string }).code === "ENOENT";
      return err({ kind: missing ? "not_found" : "failed", message: String(cause) });
    }
  }

  async writeText(path: string, text: string): Promise<Result<void, AdapterError>> {
    const abs = this.inside(path);
    if (!abs.ok) return abs;
    try {
      await mkdir(dirname(abs.value), { recursive: true });
      await writeFile(abs.value, text, { flag: "wx" });
      return ok(undefined);
    } catch (cause) {
      return err({ kind: "failed", message: String(cause) });
    }
  }

  async exists(path: string): Promise<boolean> {
    const abs = this.inside(path);
    return abs.ok && existsSync(abs.value);
  }

  async isFile(path: string): Promise<boolean> {
    const abs = this.inside(path);
    if (!abs.ok) return false;
    const st = await stat(abs.value).catch(() => null);
    return st?.isFile() === true;
  }

  async headCommit(): Promise<Result<string, AdapterError>> {
    const r = await this.git(["rev-parse", "--verify", "HEAD^{commit}"]);
    return r.ok ? ok(r.value.trim()) : r;
  }

  async blobAt(commit: string, path: string): Promise<Result<string | null, AdapterError>> {
    if (!this.inside(path).ok || !isSha(commit))
      return err({ kind: "failed", message: `bad blob request: ${commit}:${path}` });
    const r = await this.git(["rev-parse", "--verify", "--quiet", `${commit}:${path}`]);
    return ok(r.ok ? r.value.trim() : null);
  }

  async worktreeBlob(path: string): Promise<Result<string, AdapterError>> {
    if (!this.inside(path).ok)
      return err({ kind: "failed", message: `outside the repository: ${path}` });
    const r = await this.git(["hash-object", "--", path]);
    return r.ok ? ok(r.value.trim()) : r;
  }

  async diffSince(commit: string): Promise<Result<string, AdapterError>> {
    if (!isSha(commit)) return err({ kind: "failed", message: `not a commit id: ${commit}` });
    const tracked = await this.git([
      "diff",
      "-M",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      commit,
      "--",
    ]);
    if (!tracked.ok) return tracked;
    const others = await this.untrackedPaths();
    if (!others.ok) return others;
    const parts = [tracked.value];
    for (const p of others.value) parts.push(await this.untrackedDiff(p));
    return ok(parts.join("\n"));
  }

  private async untrackedPaths(): Promise<Result<readonly string[], AdapterError>> {
    const standard = await this.git(["ls-files", "-z", "--others", "--exclude-standard"]);
    if (!standard.ok) return standard;
    const ignored = await this.git([
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--",
      ...IGNORED_EXCLUDES,
    ]);
    if (!ignored.ok) return ignored;
    const seen = new Set<string>();
    for (const raw of [standard.value, ignored.value]) {
      for (const p of raw.split("\0")) if (p.length > 0) seen.add(p);
    }
    return ok([...seen]);
  }

  async restore(commit: string, path: string): Promise<Result<void, AdapterError>> {
    if (!isSha(commit) || !this.inside(path).ok)
      return err({ kind: "failed", message: `bad restore: ${commit}:${path}` });
    const r = await this.git(["checkout", commit, "--", path]);
    return r.ok ? ok(undefined) : r;
  }

  /** An untracked file as a "new file" diff, so a test config the agent added is still checked. */
  private async untrackedDiff(path: string): Promise<string> {
    const head = `diff --git a/${path} b/${path}\nnew file mode 100644\n`;
    const abs = resolve(this.root, path);
    try {
      if ((await stat(abs)).size > UNTRACKED_BYTES) return head;
      const text = await readFile(abs, "utf8");
      return (
        head +
        text
          .split("\n")
          .map((l) => `+${l}`)
          .join("\n")
      );
    } catch {
      return head;
    }
  }

  private inside(path: string): Result<string, AdapterError> {
    const abs = resolve(this.root, path);
    const rel = relative(this.root, abs);
    if (
      path.length === 0 ||
      rel.startsWith("..") ||
      rel === "" ||
      resolve(this.root, rel) !== abs
    ) {
      return err({ kind: "failed", message: `outside the repository: ${path}` });
    }
    return ok(abs);
  }

  private async git(args: readonly string[]): Promise<Result<string, AdapterError>> {
    const r = await runOrFail(this.runner, {
      argv: ["git", ...args],
      cwd: this.root,
      timeoutMs: TIMEOUT_MS,
    });
    if (r.exitCode === 0 && !r.timedOut) return ok(r.stdout);
    const message = r.stderr.trim() || `git ${args[0] ?? ""} exited ${r.exitCode}`;
    return err({ kind: r.timedOut ? "transient" : "failed", message });
  }
}

function isSha(value: string): boolean {
  return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);
}
