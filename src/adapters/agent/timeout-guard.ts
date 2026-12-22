// The timeout and caller-abort guard of one agent call (#8696). The timer functions are injected, so tests fire a
// timeout explicitly instead of racing the wall clock.

/** The two timer functions the guard uses. Injected so tests fire the timeout explicitly, not by wall clock. */
export interface GuardTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const REAL_TIMERS: GuardTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Every in-flight agent SDK call: when it started and its time limit. */
const activeControllers = new Map<AbortController, { startedAt: number; timeoutMs: number }>();

/** Aborts every in-flight agent SDK call when the CLI shuts down. */
export const allAgentGuards = {
  killAll(): void {
    for (const controller of activeControllers.keys()) controller.abort();
  },
  /** One line per in-flight agent call, for the stall report. */
  describeRunning(now = Date.now()): string[] {
    return [...activeControllers.entries()].map(([controller, c]) => {
      const mins = Math.floor((now - c.startedAt) / 60_000);
      const stopped = controller.signal.aborted ? "; told to stop but has not returned" : "";
      return `agent call, ${mins} min (limit ${Math.round(c.timeoutMs / 60_000)} min)${stopped}`;
    });
  },
};

/** Aborts the controller on timeout or when the caller's signal fires; `dispose` undoes both. */
export function armGuard(timeoutMs: number, signal: AbortSignal | undefined, timers: GuardTimers) {
  const controller = new AbortController();
  activeControllers.set(controller, { startedAt: Date.now(), timeoutMs });
  const onAbort = () => controller.abort();
  const timer = timers.setTimeout(() => {
    guard.timedOut = true;
    controller.abort();
  }, timeoutMs);
  signal?.addEventListener("abort", onAbort, { once: true });
  const guard = {
    controller,
    timedOut: false,
    dispose: () => {
      activeControllers.delete(controller);
      timers.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
  return guard;
}
