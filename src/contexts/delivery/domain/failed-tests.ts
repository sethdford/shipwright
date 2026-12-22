/**
 * Which tests failed, read from the output of the usual test runners. The test gate forgives a
 * failure that the base commit already had, so a failure it cannot name must never get past it.
 */
export interface FailedTests {
  /** `file > test` where the runner says the file; the test's name otherwise. */
  readonly names: ReadonlySet<string>;
  /** False when something failed that `names` does not hold: the output cannot excuse the run. */
  readonly complete: boolean;
}

interface RunnerFormat {
  names(lines: readonly string[]): readonly string[];
  /** The number of failed tests in the runner's own summary; absent when it prints none. */
  readonly count?: RegExp;
  /** The runner could not even run some tests, so a list of failed ones says too little. */
  readonly broken?: RegExp;
}

const matches = (lines: readonly string[], re: RegExp): readonly string[] =>
  lines.flatMap((l) => re.exec(l)?.[1] ?? []);

/** Names under the latest line that names a file. */
function underFile(lines: readonly string[], file: RegExp, test: RegExp): readonly string[] {
  let current = "";
  return lines.flatMap((l) => {
    current = file.exec(l)?.[1] ?? current;
    const name = test.exec(l)?.[1];
    return name ? [current ? `${current} > ${name}` : name] : [];
  });
}

const FORMATS: readonly RunnerFormat[] = [
  // Shipwright's own suites, and others that mark a failed file this way.
  { names: (lines) => matches(lines, /^\s*✗\s+([A-Za-z0-9._/-]+)/) },
  {
    // Bun
    names: (lines) =>
      underFile(lines, /^(\S+\.[cm]?[jt]sx?):$/, /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/),
    count: /^\s*(\d+) fail$/,
    broken: /^\s*[1-9]\d* errors?$/,
  },
  {
    // Vitest
    names: (lines) => matches(lines, /^\s*FAIL\s+(\S.*? > .+)$/),
    count: /^\s*Tests\s+(\d+) failed\b/,
    broken: /(?:^\s*Errors\s+\d+ error)|(?:\bFailed Suites \d)/,
  },
  {
    // Jest
    names: (lines) =>
      underFile(lines, /^\s*FAIL (?:\.\/)?(\S+\.[cm]?[jt]sx?)(?: \(.*\))?$/, /^\s*● (.+)$/),
    count: /^Tests:\s+(\d+) failed\b/,
    broken: /● Test suite failed to run/,
  },
  {
    // pytest
    names: (lines) => matches(lines, /^FAILED (\S+?::[^[\s]+(?:\[.*?\](?= - |$))?)/),
    count: /^(?:=+ )?(\d+) failed\b.* in [\d.]+s/,
    broken: /^(?:=+ )?(?:\d+ \w+, )*\d+ errors?\b.* in [\d.]+s/,
  },
  {
    // Go prints no totals, but a package that failed without a failed test did not build or crashed.
    names: goNames,
    broken: /(?:\[(?:build|setup) failed\])|(?:^panic: )/,
  },
];

const UNNAMED = "(no test named)";

function goNames(lines: readonly string[]): readonly string[] {
  const names: string[] = [];
  let open: string[] = [];
  for (const l of lines) {
    const test = /^\s*--- FAIL: (\S+)/.exec(l)?.[1];
    if (test) open.push(test);
    const pkg = /^FAIL\t(\S+)/.exec(l)?.[1];
    if (!pkg) continue;
    names.push(...(open.length > 0 ? open.map((t) => `${pkg} > ${t}`) : [`${pkg} > ${UNNAMED}`]));
    open = [];
  }
  return [...names, ...open];
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: removes terminal colours
const COLOURS = /\x1b\[[0-9;]*m/g;

export function parseFailedTests(output: string): FailedTests {
  const lines = output.replace(COLOURS, "").split(/\r?\n/);
  const names = new Set<string>();
  let complete = true;
  for (const format of FORMATS) {
    const found = new Set(format.names(lines));
    for (const n of found) {
      names.add(n);
      if (n.endsWith(` > ${UNNAMED}`)) complete = false;
    }
    const { count, broken } = format;
    if (broken && lines.some((l) => broken.test(l))) complete = false;
    const stated = count && matches(lines, count).reduce((sum, n) => sum + Number(n), 0);
    if (stated !== undefined && stated !== found.size) complete = false;
  }
  return { names, complete: complete && names.size > 0 };
}
