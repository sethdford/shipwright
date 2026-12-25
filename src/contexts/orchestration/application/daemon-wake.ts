import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { DaemonPorts } from "../daemon-ports";
import { appendDaemonEvent, DAEMON_CONTROL_STREAM, onMachine } from "./daemon-journal";

const WAKE = "wake";

/**
 * Lets this machine's daemon look at GitHub now instead of at its next poll. It starts nothing by
 * itself: the daemon applies its own label, limits and gates. False when no daemon runs here.
 */
export async function wakeDaemon(
  ports: DaemonPorts,
  event: { readonly type: string; readonly data: Readonly<Record<string, unknown>> },
): Promise<Result<boolean, AdapterError>> {
  const at = new Date(ports.now()).toISOString();
  const noted = await appendDaemonEvent(ports, event.type, at, event.data);
  if (!noted.ok) return noted;
  const pid = await ports.runtime.readPid();
  if (pid === null || !(await ports.runtime.isPidAlive(pid))) return ok(false);
  const runId = onMachine(DAEMON_CONTROL_STREAM, ports.machine);
  const sent = await ports.durability.signals.send({ runId, name: WAKE, payload: { at } });
  return sent.ok ? ok(true) : err({ kind: "failed", message: sent.error.message });
}

/** Takes every wake that came in: one look at GitHub answers them all. */
export async function takeWakes({ durability, machine }: DaemonPorts): Promise<boolean> {
  const runId = onMachine(DAEMON_CONTROL_STREAM, machine);
  for (let woken = false; ; woken = true) {
    const wake = await durability.signals.take(runId, WAKE);
    if (!wake.ok || wake.value === null) return woken;
  }
}
