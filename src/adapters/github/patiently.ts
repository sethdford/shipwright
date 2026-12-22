/** GitHub answers "502" or nothing now and then. That must not end a run that already cost money. */
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

/** Short, because a daemon renews the leases of its other jobs only between two writes. */
const WAITS_MS = [1_000, 4_000] as const;

export type Sleep = (ms: number) => Promise<unknown>;

/**
 * Tries `call` again when GitHub was out of reach. Only for a read, for a write that may happen
 * twice, or for one that looks first whether it already happened: the answer can get lost after the
 * work is done. A write holds the whole fenced call, so a run that lost its lease in between stops.
 */
export async function patiently<T>(
  sleep: Sleep,
  call: (attempt: number) => Promise<Result<T, AdapterError>>,
): Promise<Result<T, AdapterError>> {
  let result = await call(0);
  for (const [i, ms] of WAITS_MS.entries()) {
    if (result.ok || result.error.kind !== "transient") return result;
    await sleep(ms);
    result = await call(i + 1);
  }
  return result;
}
