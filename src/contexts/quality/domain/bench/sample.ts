import { seededRandom } from "../../../../shared/kernel/numbers";
import { byCodeUnit } from "../../../../shared/kernel/order";

/**
 * A deterministic sample of `n` items: sorted by `key` first (input order never matters), then a
 * seeded Fisher-Yates shuffle, then the first n, returned in key order.
 */
export function seededSample<T>(
  items: readonly T[],
  n: number,
  seed: number,
  key: (t: T) => string,
): T[] {
  const sorted = [...items].sort((x, y) => byCodeUnit(key(x), key(y)));
  const next = seededRandom(seed);
  for (let i = sorted.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [sorted[i], sorted[j]] = [sorted[j] as T, sorted[i] as T];
  }
  return sorted.slice(0, n).sort((x, y) => (key(x) < key(y) ? -1 : 1));
}
