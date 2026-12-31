import type { DocSource, PastChange, RepoHistory } from "../../contexts/governance";
import type { AdapterError, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";

const TIMEOUT_MS = 60_000;
const refOf = (source: DocSource): string => source.ref ?? "HEAD";
const isRef = (ref: string): boolean => !ref.startsWith("-") && !/[\s\0]/.test(ref);

const failure = (r: ProcessResult): AdapterError => ({
  kind: r.timedOut ? "transient" : "failed",
  message: r.stderr.trim() || `git exited ${r.exitCode}`,
});

/** The main line of a repository, read with git. */
export class GitRepoHistory implements RepoHistory {
  constructor(private readonly runner: ProcessRunner) {}

  async changes(
    source: DocSource,
    limit: number,
  ): Promise<Result<readonly PastChange[], AdapterError>> {
    const ref = refOf(source);
    if (!isRef(ref)) return err({ kind: "failed", message: `not a ref: ${ref}` });
    const out = await this.git(source.root, [
      ...["log", "--first-parent", "-m", "--name-only", "-z", "--format=%x01%H"],
      ...[`--max-count=${limit}`, ref, "--"],
    ]);
    if (out.exitCode !== 0 || out.timedOut) return err(failure(out));
    const parts = out.stdout.split("\u0001").filter(Boolean);
    return ok(
      parts.map((part) => {
        const [sha = "", ...paths] = part.split("\0");
        return { sha, paths: paths.map((p) => p.trim()).filter(Boolean) };
      }),
    );
  }

  async filesWith(
    source: DocSource,
    expression: string,
  ): Promise<Result<readonly string[], AdapterError>> {
    const ref = refOf(source);
    if (!isRef(ref)) return err({ kind: "failed", message: `not a ref: ${ref}` });
    const argv = ["grep", "-I", "-l", "-i", "-z", "-E", "-e", expression, ref, "--"];
    const r = await this.git(source.root, argv);
    if (r.exitCode === 1 && !r.stderr.trim()) return ok([]);
    if (r.exitCode !== 0 || r.timedOut) return err(failure(r));
    const names = r.stdout.split("\0").filter(Boolean);
    return ok(names.map((name) => name.slice(ref.length + 1)));
  }

  private git(cwd: string, args: readonly string[]): Promise<ProcessResult> {
    return runOrFail(this.runner, { argv: ["git", ...args], cwd, timeoutMs: TIMEOUT_MS });
  }
}
