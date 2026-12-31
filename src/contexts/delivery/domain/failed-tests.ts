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
  /** Test files that the runner could not run at all. */
  readonly unrun?: { names(lines: readonly string[]): readonly string[]; readonly count?: RegExp };
  /** The runner stopped early or does not say what it left out, so its list says too little. */
  readonly broken?: RegExp;
  /** What it prints after a failure when it went on to the end. */
  readonly ended?: RegExp;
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

/** pytest's "name - reason". A parameter in brackets may hold " - " itself. */
function withoutReason(line: string): string {
  const [name = ""] = line.split(" ", 1);
  const end = line.indexOf(" - ", name.includes("[") ? line.indexOf("]") : 0);
  return end < 0 ? line : line.slice(0, end);
}

const JEST_FILE = /^\s*FAIL (?:\.\/)?(\S+\.[cm]?[jt]sx?)(?: \(.*\))?$/;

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
    unrun: {
      names: (lines) => matches(lines, /^\s*FAIL\s+(\S.*?) \[ \S+ \]$/),
      count: /\bFailed Suites (\d+)/,
    },
    broken: /^\s*Errors\s+\d+ error/,
  },
  {
    // Jest
    names: (lines) => underFile(lines, JEST_FILE, /^\s*● (?!Test suite failed to run)(.+)$/),
    count: /^Tests:\s+(\d+) failed\b/,
    unrun: { names: (lines) => underFile(lines, JEST_FILE, /^\s*● (Test suite failed to run)$/) },
  },
  {
    // pytest
    names: (lines) => matches(lines, /^FAILED (\S+?::[^[\s]+(?:\[.*?\](?= - |$))?)/),
    count: /^(?:=+ )?(\d+) failed\b.* in [\d.]+s/,
    unrun: {
      names: (lines) => matches(lines, /^ERROR ([^\s:]+\.py\b.*)$/).map(withoutReason),
      count: /^(?:=+ )?(?:\d+ \w+, )*(\d+) errors?\b.* in [\d.]+s/,
    },
  },
  {
    // Go prints no totals, but a package that failed without a failed test did not build or crashed.
    names: goNames,
    unrun: { names: (lines) => matches(lines, /^FAIL\t(\S+) \[(?:build|setup) failed\]/) },
    broken: /^panic: /,
  },
  {
    // Rust. Without --no-fail-fast cargo stops at the first test program that fails.
    names: (lines) => matches(lines, /^test (.+) \.\.\. FAILED$/),
    count: /^test result: FAILED\. \d+ passed; (\d+) failed/,
    broken: /^error: could not compile/,
    ended: /^error: \d+ targets? failed:/,
  },
  {
    // Maven, which adds up failures and errors itself in this one line.
    names: (lines) =>
      matches(lines, /^\[ERROR\]\s+(\S+)(?: -- Time elapsed: .*)? <<< (?:FAILURE|ERROR)!/),
    // Modules whose packages this machine does not have, or whose build stops before their tests.
    unrun: {
      names: (lines) =>
        matches(
          lines,
          /^\[ERROR\] Failed to execute goal .*?on project (\S+): (?!There are test failures)/,
        ),
    },
    broken: /^\[ERROR\] COMPILATION ERROR/,
    ended: /^\[ERROR\] Tests run: \d+, Failures: \d+, Errors: \d+/,
  },
  {
    // Gradle
    names: (lines) => matches(lines, /^(\S.* > .+) FAILED$/),
    count: /^\d+ tests? completed, (\d+) failed/,
    unrun: { names: gradleProblems },
    broken: /^Execution failed for task ':?.*compile/,
  },
];

/** What stopped a build or one of its tasks, except failed tests, which are named themselves. */
function gradleProblems(lines: readonly string[]): readonly string[] {
  return lines.flatMap((l, i) => {
    const problem = lines[i + 1]?.trim();
    if (l.trim() !== "* What went wrong:" || !problem) return [];
    return /^> There (?:were|are) (?:failing tests|test failures)/.test(lines[i + 2] ?? "")
      ? []
      : [problem.replace(/\.$/, "")];
  });
}

const UNNAMED = "(no test named)";
/** A file that could not run on the base either had no test there that this change could break. */
const UNRUN = "(could not run)";
export const couldNotRun = (name: string): boolean => name.includes(` > ${UNRUN}`);

function goNames(lines: readonly string[]): readonly string[] {
  const names: string[] = [];
  let open: string[] = [];
  for (const l of lines) {
    const test = /^\s*--- FAIL: (\S+)/.exec(l)?.[1];
    if (test) open.push(test);
    const pkg = /^FAIL\t(\S+)(?! \[(?:build|setup) failed\])(?=\s|$)/.exec(l)?.[1];
    if (!pkg) continue;
    names.push(...(open.length > 0 ? open.map((t) => `${pkg} > ${t}`) : [`${pkg} > ${UNNAMED}`]));
    open = [];
  }
  return [...names, ...open];
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: removes terminal colours
const COLOURS = /\x1b\[[0-9;]*m/g;

/** Whether the names are all there is, going by the runner's own total. Runners that print none pass. */
function addsUp(lines: readonly string[], count: RegExp | undefined, found: number): boolean {
  if (!count) return true;
  return matches(lines, count).reduce((sum, n) => sum + Number(n), 0) === found;
}

function readFormat(format: RunnerFormat, lines: readonly string[]): FailedTests {
  const failed = new Set(format.names(lines));
  const unrun = new Set(format.unrun?.names(lines));
  const { broken, ended } = format;
  const complete =
    addsUp(lines, format.count, failed.size) &&
    addsUp(lines, format.unrun?.count, unrun.size) &&
    !(broken && lines.some((l) => broken.test(l))) &&
    !(ended && failed.size > 0 && !lines.some((l) => ended.test(l))) &&
    ![...failed].some((n) => n.endsWith(` > ${UNNAMED}`));
  return { names: new Set([...failed, ...[...unrun].map((n) => `${n} > ${UNRUN}`)]), complete };
}

function readRunners(lines: readonly string[]): FailedTests {
  const read = FORMATS.map((format) => readFormat(format, lines));
  const names = new Set(read.flatMap((r) => [...r.names]));
  return { names, complete: names.size > 0 && read.every((r) => r.complete) };
}

const TURBO = /^\s*• Packages in scope: /;
const TURBO_TASK = /^[^\s:]+:\S+$/;
const TURBO_FAILED = /^\s*Failed:\s+(\S.*)$/;
const TURBO_TASKS = /^\s*Tasks:\s+(\d+) successful, (\d+) total/;

/** What each package's runner printed. Turborepo mixes their lines and puts the task before each. */
function turboTasks(lines: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const tasks = new Map<string, string[]>();
  for (const l of lines) {
    const end = l.indexOf(": ");
    const task = l.slice(0, Math.max(end, 0));
    if (!TURBO_TASK.test(task)) continue;
    const text = l.slice(end + 2);
    const seen = tasks.get(task);
    if (seen) seen.push(text);
    else tasks.set(task, [text]);
  }
  return tasks;
}

/** Complete when each failed task names its failures and no task was left out because of them. */
function readTurbo(lines: readonly string[]): FailedTests {
  const tasks = turboTasks(lines);
  const failed = matches(lines, TURBO_FAILED).flatMap((l) => l.split(/,\s*/));
  const total = lines.map((l) => TURBO_TASKS.exec(l)).find(Boolean);
  const allRan = total ? Number(total[1]) + failed.length === Number(total[2]) : false;
  const read = failed.map((id) => {
    const task = id.trim().replace("#", ":");
    const { names, complete } = readRunners(tasks.get(task) ?? []);
    // Two packages may each have a `src/a.test.ts`.
    return { names: [...names].map((n) => `${n} [${task}]`), complete };
  });
  const names = new Set(read.flatMap((r) => r.names));
  return { names, complete: names.size > 0 && allRan && read.every((r) => r.complete) };
}

export function parseFailedTests(output: string): FailedTests {
  const lines = output.replace(COLOURS, "").split(/\r?\n/);
  return lines.some((l) => TURBO.test(l)) ? readTurbo(lines) : readRunners(lines);
}

/** The names alone, for whoever only reports them. */
export const failedTestNames = (output: string): readonly string[] => [
  ...parseFailedTests(output).names,
];
