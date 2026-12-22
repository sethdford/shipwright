/** Terminates children on SIGINT/SIGTERM (spec §5): they run in their own process groups, so the
 * terminal's Ctrl-C does not reach them. SIGTERM, a short grace, SIGKILL, then exit 130/143. */
export interface ShutdownRunner {
  killAll(signal: "SIGTERM" | "SIGKILL"): void;
}

export interface ShutdownProcess {
  on(signal: "SIGINT" | "SIGTERM", handler: () => void): unknown;
  exit(code: number): unknown;
}

/** Fans out a single shutdown signal across every registered runner. */
export class ShutdownRegistry implements ShutdownRunner {
  private readonly runners = new Set<ShutdownRunner>();

  register(runner: ShutdownRunner): void {
    this.runners.add(runner);
  }

  unregister(runner: ShutdownRunner): void {
    this.runners.delete(runner);
  }

  killAll(signal: "SIGTERM" | "SIGKILL"): void {
    for (const runner of this.runners) runner.killAll(signal);
  }
}

export function installShutdown(
  runner: ShutdownRunner,
  proc: ShutdownProcess,
  graceMs = 2000,
): void {
  let shuttingDown = false;
  const handle = (code: number) => () => {
    if (shuttingDown) return;
    shuttingDown = true;
    runner.killAll("SIGTERM");
    setTimeout(() => {
      runner.killAll("SIGKILL");
      proc.exit(code);
    }, graceMs);
  };
  proc.on("SIGINT", handle(130));
  proc.on("SIGTERM", handle(143));
}

/**
 * Once a command has returned, exits even if a leaked handle (an agent child, a timer) would keep
 * the process alive. The #4566 build loop printed its result, then hung for 47 min until the CI
 * watchdog cancelled the run. The timer is unref'd, so a process that exits on its own is not delayed.
 */
export function exitWhenDone(
  runner: ShutdownRunner,
  proc: ShutdownProcess,
  code: number,
  graceMs = 5000,
): void {
  const timer = setTimeout(() => {
    runner.killAll("SIGTERM");
    setTimeout(() => {
      runner.killAll("SIGKILL");
      proc.exit(code);
    }, 1000);
  }, graceMs);
  (timer as { unref?: () => void }).unref?.();
}
