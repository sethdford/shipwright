import type { ProcessRunner } from "../../shared/kernel/ports";

/** Runs programs in `folder` unless a request names another one: `gh` goes by where it is run. */
export const inFolder = (runner: ProcessRunner, folder?: string): ProcessRunner =>
  folder ? { run: (request) => runner.run({ cwd: folder, ...request }) } : runner;
