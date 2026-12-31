/** Logistic regression that stays careful with few examples: the prior pulls every weight to zero. */

export interface Example {
  readonly x: readonly number[];
  readonly y: 0 | 1;
}

export interface Fitted {
  readonly bias: number;
  readonly weights: readonly number[];
  readonly mean: readonly number[];
  readonly spread: readonly number[];
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));
const at = (xs: readonly number[], i: number): number => xs[i] ?? 0;
const dot = (a: readonly number[], b: readonly number[]): number =>
  a.reduce((s, v, i) => s + v * at(b, i), 0);

/** The base rate is learned freely. */
const BIAS_PULL = 0.01;
const STEPS = 30;

/** Solves `a x = b` for a small positive definite `a`. */
function solve(a: readonly (readonly number[])[], b: readonly number[]): number[] {
  const rows = a.map((row, i) => [...row, at(b, i)]);
  for (const [c, pivot] of rows.entries()) {
    for (const row of rows.slice(c + 1)) {
      const f = at(row, c) / at(pivot, c);
      for (let k = c; k < row.length; k++) row[k] = at(row, k) - f * at(pivot, k);
    }
  }
  const x: number[] = rows.map(() => 0);
  for (let r = rows.length - 1; r >= 0; r--) {
    const row = rows[r] ?? [];
    const known = x.reduce((s, v, k) => (k > r ? s + at(row, k) * v : s), 0);
    x[r] = (at(row, rows.length) - known) / at(row, r);
  }
  return x;
}

function step(
  theta: readonly number[],
  rows: readonly Example[],
  precision: readonly number[],
): number[] {
  const slope = theta.map((t, i) => -at(precision, i) * t);
  const curve = theta.map((_, i) => theta.map((_, j) => (i === j ? at(precision, i) : 0)));
  for (const { x, y } of rows) {
    const p = sigmoid(dot(theta, x));
    for (const [i, line] of curve.entries()) {
      slope[i] = at(slope, i) + (y - p) * at(x, i);
      for (let j = 0; j < line.length; j++)
        line[j] = at(line, j) + p * (1 - p) * at(x, i) * at(x, j);
    }
  }
  const move = solve(curve, slope);
  return theta.map((t, i) => t + at(move, i));
}

/** `pulls`: how hard each weight is pulled to zero. At 1, a weight of 1 on a normal-sized feature costs half a unit. */
export function fitTo(data: readonly Example[], pulls?: readonly number[]): Fitted {
  const columns = (data[0]?.x ?? []).map((_, i) => data.map((e) => at(e.x, i)));
  const mean = columns.map((c) => c.reduce((a, b) => a + b, 0) / c.length);
  const spread = columns.map((c, i) => {
    const variance = c.reduce((s, v) => s + (v - at(mean, i)) ** 2, 0) / c.length;
    return Math.sqrt(variance) || 1;
  });
  const scaled = (x: readonly number[]) => x.map((v, i) => (v - at(mean, i)) / at(spread, i));
  const rows = data.map((e) => ({ x: [1, ...scaled(e.x)], y: e.y }));
  const precision = [BIAS_PULL, ...(pulls ?? mean.map(() => 1))];
  let theta: number[] = [0, ...mean.map(() => 0)];
  for (let i = 0; i < STEPS; i++) theta = step(theta, rows, precision);
  return { bias: at(theta, 0), weights: theta.slice(1), mean, spread };
}

export function predict(m: Fitted, x: readonly number[]): number {
  return sigmoid(
    m.bias +
      dot(
        m.weights,
        x.map((v, i) => (v - at(m.mean, i)) / at(m.spread, i)),
      ),
  );
}
