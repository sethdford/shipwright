/** Scores each command's source files against the bar, and compares scores with the baseline. */
import type { Lines } from "./coverage";

/** The bar for the code behind every command. */
export const BAR = { coveragePct: 80, findings: 0 } as const;
/** Timing-dependent branches make coverage move a little between two runs of the same code. */
export const COVERAGE_SLACK = 1;

export interface Score {
  /** Lines the tests ran, in percent, rounded down to one decimal. */
  readonly coveragePct: number;
  /** Findings of Sonar's rules. */
  readonly findings: number;
}
export type Scores = Readonly<Record<string, Score>>;

export interface Measured {
  readonly lines: ReadonlyMap<string, Lines>;
  readonly findings: ReadonlyMap<string, number>;
}

/** One finding as `file:line rule: message`, so a failed run says what to fix. */
export function describeFinding(
  file: string,
  m: { readonly line?: number; readonly ruleId?: string | null; readonly message: string },
): string {
  return `${file}:${m.line ?? 0} ${m.ruleId ?? "eslint"}: ${m.message}`;
}

export function scoreFiles(files: readonly string[], measured: Measured): Score {
  let covered = 0;
  let total = 0;
  let findings = 0;
  for (const file of files) {
    const lines = measured.lines.get(file);
    if (!lines) throw new Error(`${file} was not measured`);
    covered += lines.covered;
    total += lines.total;
    findings += measured.findings.get(file) ?? 0;
  }
  // Files that only declare types have no lines to run.
  const coveragePct = total === 0 ? 100 : Math.floor((covered / total) * 1000) / 10;
  return { coveragePct, findings };
}

export function meetsBar(score: Score): boolean {
  return score.coveragePct >= BAR.coveragePct && score.findings <= BAR.findings;
}

/** What got worse than the baseline allows. A command without a baseline must meet the bar. */
export function regressions(now: Scores, baseline: Scores): string[] {
  const worse: string[] = [];
  for (const [name, score] of Object.entries(now)) {
    const was = baseline[name] ?? BAR;
    const floor = Math.min(was.coveragePct, BAR.coveragePct) - COVERAGE_SLACK;
    if (score.coveragePct < floor) {
      worse.push(`${name}: coverage fell from ${was.coveragePct}% to ${score.coveragePct}%`);
    }
    if (score.findings > was.findings) {
      worse.push(`${name}: Sonar findings rose from ${was.findings} to ${score.findings}`);
    }
  }
  return worse;
}

/**
 * Baseline entries that no longer match. Fewer findings must be recorded, so that they can't come
 * back. Coverage gains are not demanded: they depend on the provers installed on the machine.
 */
export function outdated(now: Scores, baseline: Scores): string[] {
  return Object.entries(baseline).flatMap(([name, was]) => {
    const score = now[name];
    if (!score) return [`${name}: in the baseline but not in the code`];
    return score.findings < was.findings
      ? [`${name}: Sonar findings fell from ${was.findings} to ${score.findings}`]
      : [];
  });
}
