import type { DaemonPorts } from "../daemon-ports";
import { appendDaemonEvent } from "./daemon-journal";
import { type GatesReport, gatePasses } from "./gates";

export const HELD_EVENT = "daemon.held";
export const FREED_EVENT = "daemon.freed";

/** One failed look at GitHub is no reason to say that the daemon stands still. */
const LOOKS_BEFORE_SAYING = 2;

/** The gate that keeps new issues waiting, and how many looks in a row found it closed. */
export interface DispatchHold {
  readonly gate: string;
  readonly looks: number;
}

const WHAT_HELPS: Readonly<Record<string, string>> = {
  pause: "To go on: shipwright resume",
  breaker: "To see why: shipwright breaker status",
  budget: "To see the budget: shipwright cost budget show",
  review_wip: "To go on, merge or close pull requests that wait for a person",
};

export interface HoldText {
  readonly gate: string;
  readonly detail: string;
}

export function describeHold({ gate, detail }: HoldText): string {
  const help = WHAT_HELPS[gate];
  const why = `Not taking new issues (${gate}): ${detail}`;
  return help ? `${why}. ${help}` : why;
}

/** Says once that a closed gate stops new work, and once that it opened again. */
export async function noteHold(
  ports: DaemonPorts,
  before: DispatchHold | null,
  report: GatesReport,
  say: (line: string) => void = () => {},
): Promise<DispatchHold | null> {
  const at = new Date(ports.now()).toISOString();
  const said = before !== null && before.looks >= LOOKS_BEFORE_SAYING;
  const closed = report.results.find((r) => !gatePasses(r));
  if (!closed) {
    if (said) {
      await appendDaemonEvent(ports.durability, FREED_EVENT, at, { gate: before.gate });
      say("Taking new issues again");
    }
    return null;
  }
  const { gate, detail } = closed;
  const looks = before?.gate === gate ? before.looks + 1 : 1;
  if (looks === LOOKS_BEFORE_SAYING) {
    await appendDaemonEvent(ports.durability, HELD_EVENT, at, { gate, detail });
    say(describeHold({ gate, detail }));
  }
  return { gate, looks };
}
