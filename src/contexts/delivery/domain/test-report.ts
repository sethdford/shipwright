import { notByThisChange } from "./test-file-of";

/** What the test stage found beside its verdict. The pull request shows it; it never blocks a run. */
const SHOWN = 20;

const NUMBER = String.raw`\| ([\d.]+) `;

/**
 * Total coverage as the usual tools print it, in percent, on a line with single spaces. A table's
 * "Lines" column counts.
 */
const TOTALS: readonly RegExp[] = [
  // Istanbul (Jest, Vitest, c8): statements, branches, functions, lines
  new RegExp(`^All files ${NUMBER.repeat(4)}\\|`),
  // Bun: functions, lines
  new RegExp(`^All files ${NUMBER.repeat(2)}\\|`),
  // Istanbul's text summary
  /^Lines : ([\d.]+)%/,
  // coverage.py
  /^TOTAL (?:\d+ )+([\d.]+)%$/,
  // go tool cover -func
  /^total: \(statements\) ([\d.]+)%/,
  // cargo tarpaulin
  /^([\d.]+)% coverage\b/,
];

// biome-ignore lint/suspicious/noControlCharactersInRegex: removes terminal colours
const COLOURS = /\x1b\[[0-9;]*m/g;

/** The lines without colours, and with single spaces. */
const plainLines = (output: string): string[] =>
  output
    .replace(COLOURS, "")
    .split("\n")
    .map((l) => l.split(/\s+/).filter(Boolean).join(" "));

/** The last total the output states; null when it states none. */
export function readCoverage(output: string): number | null {
  const lines = plainLines(output).reverse();
  for (const total of TOTALS) {
    const found = lines.map((l) => total.exec(l)).find((m) => m !== null);
    const pct = Number(found?.at(-1) ?? Number.NaN);
    if (pct >= 0 && pct <= 100) return pct;
  }
  return null;
}

export interface TestCounts {
  readonly passed: number;
  readonly failed: number;
}

/** The lines on which the usual runners sum up a run. */
const SUMMARIES: readonly RegExp[] = [
  // Jest, Vitest
  /^Tests:? .*\b(?:passed|failed)\b/,
  // pytest
  /^=+ .*\b(?:passed|failed)\b.* in [\d.]+s\b/,
  // cargo test
  /^test result: /,
  // Bun, Mocha
  /^\d+ (?:pass|fail|passing|failing)\b/,
  // node --test
  /^[#ℹ] (?:pass|fail) \d+$/,
];

function amount(line: string, word: "pass" | "fail"): number {
  const before = new RegExp(`(\\d+) ${word}`).exec(line);
  const after = new RegExp(`^[#ℹ] ${word} (\\d+)$`).exec(line);
  return Number(before?.[1] ?? after?.[1] ?? 0);
}

/** How many tests ran, over all summaries in the output; null when it states none. */
export function readTestCounts(output: string): TestCounts | null {
  const summaries = plainLines(output).filter((l) => SUMMARIES.some((s) => s.test(l)));
  const total = (word: "pass" | "fail") => summaries.reduce((n, l) => n + amount(l, word), 0);
  const [passed, failed] = [total("pass"), total("fail")];
  return passed + failed > 0 ? { passed, failed } : null;
}

const MAVEN = /^\[\w+\] Tests run: (\d+), Failures: 0, Errors: 0, Skipped: (\d+)$/;

/** Whether the output itself says that a test ran and passed: a command that ran nothing succeeds too. */
export function saysTestsPassed(output: string): boolean {
  if ((readTestCounts(output)?.passed ?? 0) > 0) return true;
  const sums = plainLines(output).flatMap((l) => MAVEN.exec(l) ?? []);
  return Number(sums[1] ?? 0) > Number(sums[2] ?? 0);
}

/** Coverage against the template's `coverage_min`; empty when the template sets no limit. */
export function describeCoverage(output: string, minimum: number): string {
  if (minimum <= 0) return "";
  const pct = readCoverage(output);
  if (pct === null) return `not measured: the test command prints no total (template: ${minimum}%)`;
  return `${pct}%, ${pct < minimum ? "below" : "meets"} the template's ${minimum}%`;
}

/** A test's name comes from the code under test: plain text on one line, and no mention or markup. */
const inert = (name: string) =>
  name
    .replace(/[`\s]+/g, " ")
    .trim()
    .slice(0, 200);

/** The tests' lines of the pull request. */
export function testLines(v: {
  readonly testCommand: string;
  readonly testsPassed: boolean;
  readonly oldFailures?: readonly string[];
  readonly coverage?: string;
}): string[] {
  const old = v.oldFailures ?? [];
  const failed = old.length === 1 ? "1 test" : `${old.length} tests`;
  const but = old.length > 0 ? `, except ${failed} that ${notByThisChange(old)}:` : "";
  const more = old.length - SHOWN;
  return [
    `- **Tests (\`${v.testCommand || "none"}\`):** ${v.testsPassed ? "PASS" : "FAIL"}${but}`,
    ...old.slice(0, SHOWN).map((name) => `  - \`${inert(name)}\``),
    ...(more > 0 ? [`  - and ${more} more`] : []),
    ...(v.coverage ? [`- **Coverage:** ${v.coverage}`] : []),
  ];
}
