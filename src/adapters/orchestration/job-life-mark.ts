import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import type { SpawnedJob } from "../../contexts/orchestration";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { runOrFail } from "../process/run-or-fail";

/** No lock, so that a look from outside never makes a git command of the agent fail. */
const GIT = ["git", "--no-optional-locks"];
const LOOKS: ReadonlyArray<readonly string[]> = [
  [...GIT, "rev-parse", "HEAD"],
  [...GIT, "status", "--porcelain"],
  [...GIT, "diff", "HEAD"],
];

/** The size of the job's log, its commits and its uncommitted work, as one short text. */
export async function jobLifeMark(
  runner: ProcessRunner,
  { pid, worktree }: SpawnedJob,
  logPath: string,
): Promise<string | null> {
  const run = (argv: readonly string[]) =>
    runOrFail(runner, { argv: [...argv], cwd: worktree, timeoutMs: 30_000 });
  const process = await run(["ps", "-o", "stat=", "-p", String(pid)]);
  // T: paused from the dashboard. It is quiet because a person wants it to be.
  if (process.exitCode !== 0 || process.stdout.trim().startsWith("T")) return null;
  const hash = createHash("sha256");
  for (const argv of LOOKS) {
    const seen = await run(argv);
    if (seen.exitCode !== 0) return null;
    hash.update(seen.stdout);
  }
  const written = statSync(logPath, { throwIfNoEntry: false })?.size ?? 0;
  return `${written}:${hash.digest("hex")}`;
}
