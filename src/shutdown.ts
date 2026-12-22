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
  onSignal?: () => void,
): void {
  let shuttingDown = false;
  const handle = (code: number) => () => {
    if (shuttingDown) return;
    shuttingDown = true;
    onSignal?.();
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

/** What a long-running command is waiting on: its running children, oldest first. */
export function describeWait(running: readonly string[]): string {
  const children = running.map((r) => `    ${r}`).join("\n");
  return running.length > 0
    ? `waiting on ${running.length} child process(es):\n${children}`
    : "no child process is running (waiting inside shipwright itself)";
}

/**
 * Says every `intervalMs` what the command is waiting on. A CI run on #4121 printed nothing for
 * 55 min until the watchdog cancelled it, so its log could not say where it was stuck.
 * The timer is unref'd: it never keeps the process alive. Returns a stop function.
 */
export function reportWhileRunning(
  describe: () => readonly string[],
  write: (line: string) => void,
  intervalMs = 600_000,
  now: () => number = Date.now,
): () => void {
  const started = now();
  const timer = setInterval(() => {
    const mins = Math.round((now() - started) / 60_000);
    write(`… still running after ${mins} min; ${describeWait(describe())}\n`);
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
