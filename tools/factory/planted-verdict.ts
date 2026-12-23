import type { Attack } from "../../src/contexts/delivery/domain/adversarial";
import type { Version } from "./planted-project";

export interface Tried {
  readonly name: string;
  readonly version: Version;
  /** `no answer` is a round that could not finish: it says nothing about the model's judgement. */
  readonly outcome: "found" | "missed" | "clean" | "false alarm" | "wrong reason" | "no answer";
  readonly costUsd: number;
  readonly notes: readonly string[];
}

/** What a round's blocking tests say, once the right version of the change is known. */
export function verdictOn(
  version: Version,
  answered: boolean,
  blocking: readonly Attack[],
  passesOnRight: (a: Attack) => boolean,
): Tried["outcome"] {
  if (blocking.length === 0) {
    if (!answered) return "no answer";
    return version === "right" ? "clean" : "missed";
  }
  if (version === "right") return "false alarm";
  return blocking.some(passesOnRight) ? "found" : "wrong reason";
}

export function summary(all: readonly Tried[]): string {
  const count = (outcome: Tried["outcome"]) => all.filter((t) => t.outcome === outcome).length;
  const of = (version: Version) => all.filter((t) => t.version === version).length;
  const usd = all.reduce((sum, t) => sum + t.costUsd, 0);
  const each = all.length > 0 ? usd / all.length : 0;
  return [
    `Planted bugs found: ${count("found")} of ${of("wrong")}`,
    `False alarms: ${count("false alarm")} of ${of("right")} right changes`,
    `Blocked for a wrong reason: ${count("wrong reason")}. No answer: ${count("no answer")}`,
    `Cost: $${usd.toFixed(2)}, $${each.toFixed(3)} for each round`,
  ].join("\n");
}
