import { CANCEL_SIGNAL, issueRunId, stoppedByPerson } from "../../../shared/kernel/run-signals";
import type { DaemonPorts } from "../daemon-ports";

/** Takes a person's order to stop the work on this issue; answers with the line that says so. */
export async function stoppedOrder(ports: DaemonPorts, issue: number): Promise<string | null> {
  const order = await ports.durability.signals.take(issueRunId(issue), CANCEL_SIGNAL);
  if (!order.ok || !order.value) return null;
  return stoppedByPerson.line(String(order.value.payload.reason ?? "no reason given"));
}
