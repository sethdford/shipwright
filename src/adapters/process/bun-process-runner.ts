import type { ProcessRequest, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { askingAgain } from "./gh-read-retry";
import { runViaSpawnSyncFallback } from "./node-spawn-fallback";

type Signal = "SIGTERM" | "SIGKILL";

export interface BunProcessRunnerOptions {
  /** Time between SIGTERM and SIGKILL on timeout. */
  readonly killGraceMs?: number;
  /**
   * Max time to keep reading pipes after the child has exited. Output written after this
   * deadline is dropped. Without a timeout, a background grandchild that outlives the leader is
   * not killed and may keep running after run() returns (same as the bash version).
   */
  readonly drainMs?: number;
  /** SIGKILL the child's whole process group after every run, so leftover background jobs die. */
  readonly reapGroup?: boolean;
}

/**
 * Signals a whole process group. Never throws: it runs from timers and from `killAll`'s loop,
 * where a failed kill (already gone, EPERM) must not crash the daemon or abort the other kills.
 */
function killGroup(pid: number, signal: Signal): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH (group already gone) or any other failure: nothing useful to do.
  }
}

/** Every in-flight child across all runners: its command and when it started. */
const allActive = new Map<
  number,
  { readonly argv: readonly string[]; readonly startedAt: number }
>();

/** The last few children to finish, newest last: what ran just before a stall. */
const recentlyFinished: string[] = [];
const RECENT_LIMIT = 5;

function forget(pid: number, outcome: string): void {
  const child = allActive.get(pid);
  allActive.delete(pid);
  if (child) rememberFinished(pid, child.argv, child.startedAt, outcome);
}

function rememberFinished(pid: number, argv: readonly string[], startedAt: number, code: string) {
  const secs = Math.round((Date.now() - startedAt) / 1000);
  const at = new Date().toISOString().slice(11, 19);
  const cmd = argv.slice(0, 4).join(" ");
  const short = cmd.length > 160 ? `${cmd.slice(0, 160)}…` : cmd;
  recentlyFinished.push(`pid ${pid}, ${code}, ended ${at}Z after ${secs}s: ${short}`);
  if (recentlyFinished.length > RECENT_LIMIT) recentlyFinished.shift();
}

/** Shutdown handle covering every in-flight child process group across all BunProcessRunner instances. */
export const allProcessRunners = {
  killAll(signal: Signal = "SIGTERM"): void {
    for (const pid of allActive.keys()) killGroup(pid, signal);
  },
  /** One line per running child, oldest first: what a stalled run is waiting on. */
  describeRunning(now = Date.now()): string[] {
    return [...allActive.entries()].map(([pid, c]) => {
      const mins = Math.floor((now - c.startedAt) / 60_000);
      const cmd = c.argv.slice(0, 4).join(" ");
      const shown = cmd.length > 160 ? `${cmd.slice(0, 160)}…` : cmd;
      return `pid ${pid}, ${mins} min: ${shown}`;
    });
  },
  /** The last children to finish, oldest first. */
  describeFinished(): string[] {
    return [...recentlyFinished];
  },
};

type ProcessOutput = ReadableStream<Uint8Array> | number | null | undefined;

/** Reads a stream to the end, or until `deadline` (a promise) settles, whichever is first. */
async function readAll(
  stream: ProcessOutput,
  deadline: Promise<void>,
  onOutput?: (chunk: string) => void,
): Promise<string> {
  if (!stream || typeof stream === "number" || typeof stream.getReader !== "function") return "";
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let completed = false;
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        return;
      }
      const chunk = decoder.decode(value, { stream: true });
      text += chunk;
      if (onOutput && chunk) onOutput(chunk);
    }
  })();
  await Promise.race([pump, deadline]);
  if (!completed) await reader.cancel().catch(() => {});
  await pump.catch(() => {});
  try {
    reader.releaseLock();
  } catch {
    // Already released on cancel/close.
  }
  return text + decoder.decode();
}

export function isTransientSpawnEbadf(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: unknown; errno?: unknown; syscall?: unknown; message?: unknown };
  const text = `${String(e.message ?? "")} ${String(error)}`;
  const isEbadf = e.code === "EBADF" || e.errno === -9 || text.includes("EBADF");
  return (
    isEbadf && (e.syscall === "epoll_ctl" || text.includes("epoll_ctl") || text.includes("EBADF"))
  );
}

/**
 * Runs a program with an argv array. Never invokes a shell, so arguments are never re-parsed.
 * Each child gets its own process group so timeouts and `killAll` reach grandchildren too.
 */
export class BunProcessRunner implements ProcessRunner {
  private readonly active = new Set<number>();
  private readonly killGraceMs: number;
  private readonly drainMs: number;
  private readonly reapGroup: boolean;

  constructor(options: BunProcessRunnerOptions = {}) {
    this.killGraceMs = options.killGraceMs ?? 2000;
    this.drainMs = options.drainMs ?? 1000;
    this.reapGroup = options.reapGroup ?? false;
  }

  /**
   * Signals every in-flight child's process group with exactly the given signal; it does not
   * escalate. Callers should send SIGTERM, wait a grace period, then send SIGKILL. Children are detached, so they no longer
   * receive the terminal's Ctrl-C; the entry point must call this from its SIGINT/SIGTERM handlers.
   */
  killAll(signal: Signal = "SIGTERM"): void {
    for (const pid of this.active) killGroup(pid, signal);
  }

  async run(request: ProcessRequest): Promise<ProcessResult> {
    if (request.argv.length === 0) throw new Error("argv must not be empty");
    return askingAgain(request, () => this.runOnce(request));
  }

  private async runOnce(request: ProcessRequest): Promise<ProcessResult> {
    let spawned: ReturnType<BunProcessRunner["spawn"]> | undefined;
    try {
      spawned = await this.spawnWithRetry(request);
      return await this.awaitSpawned(spawned, request);
    } catch (error) {
      if (!isTransientSpawnEbadf(error)) throw error;
      if (spawned && !spawned.hasExited()) {
        killGroup(spawned.proc.pid, "SIGKILL");
        await Bun.sleep(25);
      }
      return runViaSpawnSyncFallback(request);
    }
  }

  private async awaitSpawned(
    spawned: ReturnType<BunProcessRunner["spawn"]>,
    request: ProcessRequest,
  ): Promise<ProcessResult> {
    const { proc, exited, hasExited } = spawned;
    const { pid, stdout: outStream, stderr: errStream } = proc;
    this.active.add(pid);
    allActive.set(pid, { argv: request.argv, startedAt: Date.now() });
    const timers: ReturnType<typeof setTimeout>[] = [];
    let timedOut = false;
    let aborted = false;
    let outcome = "failed to run";
    const stop = (why: "timeout" | "abort") => {
      if (hasExited()) return;
      if (why === "timeout") timedOut = true;
      else aborted = true;
      this.terminate(pid, timers);
    };
    const onAbort = () => stop("abort");
    request.abort?.addEventListener("abort", onAbort, { once: true });
    try {
      if (request.abort?.aborted) stop("abort");
      if (request.timeoutMs !== undefined) {
        timers.push(setTimeout(() => stop("timeout"), request.timeoutMs));
      }
      const collected = this.collect(exited, outStream, errStream, timers, request.onOutput);
      const [stdout, stderr, exitCode] = await collected;
      outcome = aborted ? "stopped" : `exit ${exitCode}`;
      if (timedOut) outcome = "timed out";
      return { exitCode, stdout, stderr, timedOut };
    } finally {
      request.abort?.removeEventListener("abort", onAbort);
      // The leader may have exited on SIGTERM while a grandchild ignored it: don't leave it behind.
      if (timedOut || aborted || this.reapGroup) killGroup(pid, "SIGKILL");
      for (const timer of timers) clearTimeout(timer);
      this.active.delete(pid);
      forget(pid, outcome);
    }
  }

  private async spawnWithRetry(request: ProcessRequest) {
    const delays = [15, 30, 60];
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        return this.spawn(request);
      } catch (error) {
        if (!isTransientSpawnEbadf(error) || attempt === delays.length) throw error;
        await Bun.sleep(delays[attempt] ?? 30);
      }
    }
    return this.spawn(request);
  }

  private spawn(request: ProcessRequest) {
    let done = false;
    let resolveExit!: (code: number) => void;
    let rejectExit!: (error: Error) => void;
    const exited = new Promise<number>((resolve, reject) => {
      resolveExit = resolve;
      rejectExit = reject;
    });
    // Prevent UnhandledPromiseRejection if Bun.spawn triggers onExit(EBADF) while throwing/retrying.
    exited.catch(() => {});
    const proc = Bun.spawn([...request.argv], {
      cwd: request.cwd,
      env: request.env ? { ...request.env } : undefined,
      stdin: request.stdin === undefined ? "ignore" : new Blob([request.stdin]),
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
      onExit: (_sub, code, signalCode, error) => {
        done = true;
        if (error) rejectExit(error);
        else if (typeof code === "number") resolveExit(code);
        else if (typeof signalCode === "number") resolveExit(128 + signalCode);
        else resolveExit(1);
      },
    });
    return { proc, exited, hasExited: () => done };
  }

  /** SIGTERM now, SIGKILL after the grace period. */
  private terminate(pid: number, timers: ReturnType<typeof setTimeout>[]): void {
    killGroup(pid, "SIGTERM");
    timers.push(setTimeout(() => killGroup(pid, "SIGKILL"), this.killGraceMs));
  }

  private collect(
    exited: Promise<number>,
    outStream: ReadableStream<Uint8Array> | number | null | undefined,
    errStream: ReadableStream<Uint8Array> | number | null | undefined,
    timers: ReturnType<typeof setTimeout>[],
    onOutput?: (chunk: string) => void,
  ) {
    // Pipes may be held open by grandchildren: bound the drain once the child itself is gone.
    let settled = false;
    const deadline = exited.then(
      () => {
        if (settled) return;
        return new Promise<void>((resolve) => {
          timers.push(setTimeout(resolve, this.drainMs));
        });
      },
      () => {},
    );
    return Promise.all([
      readAll(outStream, deadline, onOutput),
      readAll(errStream, deadline, onOutput),
      exited,
    ]).finally(() => {
      settled = true;
    });
  }
}
