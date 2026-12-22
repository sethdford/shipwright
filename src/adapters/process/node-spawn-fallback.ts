import type { ProcessRequest, ProcessResult } from "../../shared/kernel/ports";

function exitCodeFor(proc: Bun.SyncSubprocess<"pipe", "pipe">) {
  if (typeof proc.exitCode === "number") return proc.exitCode;
  if (proc.signalCode) return 128;
  return 1;
}

/**
 * Synchronous fallback used ONLY when Bun's async `Bun.spawn` repeatedly fails with a
 * transient `epoll_ctl EBADF` error under heavy concurrency. `Bun.spawnSync` avoids the
 * async epoll fd registration path completely.
 */
export function runViaSpawnSyncFallback(request: ProcessRequest): ProcessResult {
  const proc = Bun.spawnSync([...request.argv], {
    cwd: request.cwd,
    env: request.env ? { ...request.env } : undefined,
    stdin: request.stdin === undefined ? "ignore" : new TextEncoder().encode(request.stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: request.timeoutMs,
  });
  const timedOut = proc.signalCode === "SIGTERM" && request.timeoutMs !== undefined;
  const exitCode = exitCodeFor(proc);
  return {
    exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
    timedOut,
  };
}
