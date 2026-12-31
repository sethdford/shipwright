import type { ProcessRunner } from "../../shared/kernel/ports";
import { runOrFail } from "../process/run-or-fail";

const COPY_TIMEOUT_MS = 600_000;
const COPY = 'set -euo pipefail; source "$1"; _test_sandbox_copy_deps "$2" "$3"';

/**
 * Copies the installed packages of checkout `from`, at any depth, into the same places of checkout `to`.
 * `lib` is scripts/lib/test-sandbox.sh, which knows their names.
 */
export async function copyDependencies(
  runner: ProcessRunner,
  lib: string,
  from: string,
  to: string,
  env: Readonly<Record<string, string>>,
): Promise<void> {
  const argv = ["bash", "-c", COPY, "_", lib, from, to];
  await runOrFail(runner, { argv, env, timeoutMs: COPY_TIMEOUT_MS });
}
