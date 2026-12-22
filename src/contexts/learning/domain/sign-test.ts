/** Exact one-sided binomial sign test for paired runs, with a zero-regression guard. Pure domain (F1). */

export interface SignTestVerdict {
  readonly candidate: string;
  readonly baseline: string;
  readonly wins: number;
  readonly losses: number;
  readonly ties: number;
  readonly pValue: number;
  readonly alpha: number;
  readonly promoted: boolean;
  readonly reason: string;
}

function binomialCdfTail(k: number, n: number): number {
  if (n <= 0) return 1;
  let sum = 0;
  let coeff = 1;
  for (let i = 0; i <= n; i++) {
    if (i > 0) coeff = (coeff * (n - i + 1)) / i;
    if (i >= k) sum += coeff;
  }
  return Math.min(1, sum * 0.5 ** n);
}

function reasonFor(
  promoted: boolean,
  candidate: string,
  baseline: string,
  wins: number,
  pValue: number,
  alpha: number,
  losses: number,
  n: number,
) {
  if (promoted)
    return `Promoted '${candidate}' over '${baseline}': ${wins} wins, 0 regressions (p=${pValue} <= ${alpha}).`;
  if (losses > 0)
    return `Rejected '${candidate}': ${losses} regression(s) vs '${baseline}' (wins=${wins}, p=${pValue}).`;
  return `Hold '${candidate}': insufficient evidence (wins=${wins}, n=${n}, p=${pValue} > ${alpha}).`;
}

/** Exact one-sided binomial paired sign-test with zero-regression guard. */
export function exactPairedSignTest(
  wins: number,
  losses: number,
  ties: number,
  candidate: string,
  baseline: string,
  alpha = 0.05,
): SignTestVerdict {
  const n = wins + losses;
  const pValue = n === 0 ? 1 : Number(binomialCdfTail(wins, n).toFixed(4));
  const promoted = n > 0 && wins > losses && losses === 0 && pValue <= alpha;
  const reason = reasonFor(promoted, candidate, baseline, wins, pValue, alpha, losses, n);
  return { candidate, baseline, wins, losses, ties, pValue, alpha, promoted, reason };
}
