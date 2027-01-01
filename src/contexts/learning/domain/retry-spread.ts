import { fnv1a } from "../../../shared/kernel/fnv";

/** At most this much longer: a wait keeps its order of size. */
const MAX_EXTRA = 0.5;

/**
 * Makes a wait up to half as long again. Runs that fail together, as in an outage, then don't come back
 * together. The extra part follows from `key` and not from chance, so a replay gives the same time. It never
 * shortens a wait.
 */
export function spreadDelay(delayMs: number, key: string): number {
  const share = Number.parseInt(fnv1a(key), 16) / 2 ** 32;
  return delayMs + Math.floor(delayMs * MAX_EXTRA * share);
}
