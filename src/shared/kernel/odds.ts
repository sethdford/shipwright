/** Chances from counted runs, always with how sure they are. Pure (F1). */

export interface Interval {
  readonly low: number;
  readonly high: number;
}

/** Wilson's 95% interval for `wins` out of `runs`. Without runs everything is possible. */
export function wilson(wins: number, runs: number): Interval {
  if (runs <= 0) return { low: 0, high: 1 };
  const z = 1.96;
  const p = wins / runs;
  const mid = p + (z * z) / (2 * runs);
  const half = z * Math.sqrt((p * (1 - p)) / runs + (z * z) / (4 * runs * runs));
  const scale = 1 + (z * z) / runs;
  return { low: Math.max(0, (mid - half) / scale), high: Math.min(1, (mid + half) / scale) };
}

/** The rate of the first group minus that of the second, with Newcombe's 95% interval. */
export function rateDifference(
  a: { readonly wins: number; readonly runs: number },
  b: { readonly wins: number; readonly runs: number },
): Interval & { readonly gain: number } {
  const [pa, pb] = [a, b].map((g) => (g.runs > 0 ? g.wins / g.runs : 0)) as [number, number];
  const [ia, ib] = [wilson(a.wins, a.runs), wilson(b.wins, b.runs)];
  const gain = pa - pb;
  return {
    gain,
    low: gain - Math.hypot(pa - ia.low, ib.high - pb),
    high: gain + Math.hypot(ia.high - pa, pb - ib.low),
  };
}

/** A chance from few runs, pulled toward `prior` as if `weight` more runs had said that. */
export const shrunk = (wins: number, runs: number, prior: number, weight: number): number =>
  (wins + prior * weight) / (runs + weight);

/** The value below which the share `q` of the numbers lies. Null without numbers. */
export function quantile(values: readonly number[], q: number): number | null {
  const sorted = values.toSorted((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.floor(sorted.length * q));
  return sorted[at] ?? null;
}

/** The chance of at most `hits` in `n` tries when each has the chance `p`. */
function atMost(hits: number, n: number, p: number): number {
  let term = (1 - p) ** n;
  let sum = term;
  for (let k = 1; k <= hits; k++) {
    term *= ((n - k + 1) / k) * (p / (1 - p));
    sum += term;
  }
  return sum;
}

/** The highest true rate that `hits` of `n` still allow, with 95% confidence (Clopper and Pearson, one side). */
export function upperLimit(hits: number, n: number): number {
  if (n <= 0 || hits >= n) return 1;
  let [low, high] = [hits / n, 1];
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (atMost(hits, n, mid) > 0.05) low = mid;
    else high = mid;
  }
  return high;
}
