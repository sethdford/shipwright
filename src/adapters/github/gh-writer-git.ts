import type { WriteOutcome } from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { classifyGhError } from "./gh-json";

const gitPrefix = (repoDir: string): string[] => [
  "git",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-C",
  repoDir,
];

/** Fast-forwards `origin`'s `branch` to `sha` without hooks or force. */
export async function gitPushRef(
  runner: ProcessRunner,
  repoDir: string,
  branch: string,
  sha: string,
): Promise<Result<WriteOutcome, AdapterError>> {
  const git = gitPrefix(repoDir);
  const ref = `refs/heads/${branch}`;
  const remote = await runOrFail(runner, {
    argv: [...git, "ls-remote", "origin", ref],
    timeoutMs: 60_000,
  });
  if (remote.exitCode === 0 && remote.stdout.startsWith(sha)) return ok("unchanged");
  const push = await runOrFail(runner, {
    argv: [...git, "push", "--no-verify", "origin", `${sha}:${ref}`],
    timeoutMs: 180_000,
  });
  return push.exitCode === 0 && !push.timedOut ? ok("done") : err(classifyGhError(push));
}

/** Pushes current HEAD to `origin`'s `branch` without force or hooks. */
export async function gitPushHead(
  runner: ProcessRunner,
  repoDir: string,
  branch: string,
): Promise<Result<WriteOutcome, AdapterError>> {
  const push = await runOrFail(runner, {
    argv: [
      ...gitPrefix(repoDir),
      "push",
      "--no-verify",
      "-u",
      "origin",
      `HEAD:refs/heads/${branch}`,
    ],
    timeoutMs: 180_000,
  });
  return push.exitCode === 0 && !push.timedOut ? ok("done") : err(classifyGhError(push));
}
