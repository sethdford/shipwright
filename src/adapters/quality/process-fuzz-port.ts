import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import {
  type FuzzCampaignReport,
  type FuzzPort,
  type FuzzRequest,
  hangReport,
} from "../../contexts/quality";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { type FuzzJob, REPORT } from "./fuzz-worker";

const WORKER = join(import.meta.dir, "fuzz-worker.ts");
const GIT_TIMEOUT_MS = 60_000;

const failed = (message: string): Result<never, AdapterError> => err({ kind: "failed", message });

/** Lets the old code find the installed packages, of the repository and of the folders down to its file. */
function linkPackages(root: string, old: string, folder: string): void {
  const parts = folder.split("/").filter(Boolean);
  for (let depth = 0; depth <= parts.length; depth++) {
    const at = join(...parts.slice(0, depth), "node_modules");
    if (
      existsSync(join(root, at)) &&
      existsSync(dirname(join(old, at))) &&
      !existsSync(join(old, at))
    )
      symlinkSync(join(root, at), join(old, at));
  }
}

/** Fuzzes a function of the project in a process that has no secrets and an empty folder to stand in. */
export class ProcessFuzzPort implements FuzzPort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {}

  async run(request: FuzzRequest): Promise<Result<FuzzCampaignReport, AdapterError>> {
    const file = resolve(this.cwd(), request.file);
    if (!existsSync(file)) return failed(`There is no file ${request.file}`);
    const folder = mkdtempSync(join(tmpdir(), "sw-fuzz-"));
    try {
      const old = request.against ? await this.oldVersion(file, request.against, folder) : ok(null);
      if (!old.ok) return old;
      const { name, kind, iterations, seed } = request;
      const job: FuzzJob = { file, name, kind, iterations, seed };
      const whole = old.value ? { ...job, oldFile: old.value } : job;
      return await this.fuzz(request, whole, folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  private async fuzz(
    { name, against, seed, iterations, timeoutS }: FuzzRequest,
    job: FuzzJob,
    folder: string,
  ): Promise<Result<FuzzCampaignReport, AdapterError>> {
    const home = join(folder, "home");
    mkdirSync(home);
    const trying = join(folder, "trying");
    const done = await runOrFail(this.runner, {
      argv: [process.execPath, WORKER, trying],
      stdin: JSON.stringify(job),
      cwd: home,
      env: { PATH: this.env.PATH ?? "", HOME: home, TMPDIR: home },
      timeoutMs: timeoutS * 1000,
    });
    const report = done.stdout.split("\n").findLast((line) => line.startsWith(REPORT));
    if (report) {
      const answer = JSON.parse(report.slice(REPORT.length));
      return answer.report ? ok(answer.report) : failed(answer.error);
    }
    if (!existsSync(trying)) return failed(done.stderr.trim().slice(-800) || "it did not start");
    const input = readFileSync(trying, "utf8");
    if (!done.timedOut) return failed(`${name}(${input}) ended the whole process`);
    const mode = against ? "differential" : "crash";
    const run = { schema: 1, targetName: name, mode, seed, iterations, uniqueCrashes: 1 } as const;
    return ok(hangReport(run, input, timeoutS));
  }

  /** The same file as it was at `ref`, with everything it imports from the project. */
  private async oldVersion(
    file: string,
    ref: string,
    folder: string,
  ): Promise<Result<string, AdapterError>> {
    const git = async (cwd: string, ...args: string[]) =>
      runOrFail(this.runner, { argv: ["git", ...args], cwd, timeoutMs: GIT_TIMEOUT_MS });
    const top = await git(this.cwd(), "rev-parse", "--show-toplevel");
    if (top.exitCode !== 0) return failed("--against needs a git repository");
    const root = top.stdout.trim();
    const commit = `${ref}^{commit}`;
    const found = await git(root, "rev-parse", "--verify", "--quiet", "--end-of-options", commit);
    if (found.exitCode !== 0) return failed(`git knows no commit "${ref}"`);
    const old = join(folder, "old");
    const cloned = await git(root, "clone", "-q", "--shared", "--no-checkout", root, old);
    if (cloned.exitCode !== 0) return failed(cloned.stderr.trim());
    const out = await git(old, "checkout", "-q", "--detach", found.stdout.trim());
    if (out.exitCode !== 0) return failed(out.stderr.trim());
    linkPackages(root, old, relative(root, dirname(file)));
    const same = join(old, relative(root, file));
    return existsSync(same) ? ok(same) : failed(`${ref} has no such file`);
  }
}
