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

/**
 * What a long-running command is waiting on: its running children, oldest first. With nothing
 * running, names the last line it printed (#9225): a steward polling CI read like a hang.
 */
export function describeWait(
  running: readonly string[],
  finished: readonly string[] = [],
  lastOutput?: string,
): string {
  const list = (lines: readonly string[]) => lines.map((r) => `    ${r}`).join("\n");
  const last = lastOutput?.trim().slice(0, 200);
  const idle = last
    ? `no child process or agent call is running; last output: ${last}`
    : "no child process or agent call is running (waiting inside shipwright itself)";
  const now =
    running.length > 0
      ? `waiting on ${running.length} child process(es) or agent call(s):\n${list(running)}`
      : idle;
  return finished.length > 0 ? `${now}\n  last to finish:\n${list(finished)}` : now;
}

/** The last non-empty line in a stdout chunk, or `previous` if the chunk has none. */
export function lastLineOf(chunk: unknown, previous?: string): string | undefined {
  if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) return previous;
  const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  return lines[lines.length - 1] ?? previous;
}

/**
 * Says every `intervalMs` what the command is waiting on. A CI run on #4121 printed nothing for
 * 55 min until the watchdog cancelled it, so its log could not say where it was stuck.
 * The timer is unref'd: it never keeps the process alive. Returns a stop function.
 */
export function reportWhileRunning(
  describe: () => string,
  write: (line: string) => void,
  intervalMs = 600_000,
  now: () => number = Date.now,
): () => void {
  const started = now();
  const timer = setInterval(() => {
    const mins = Math.round((now() - started) / 60_000);
    write(`… still running after ${mins} min; ${describe()}\n`);
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
