import { anyOf } from "../../../shared/kernel/text";
import { namesCriterion } from "./manifest";

/**
 * Reads one test run. Before implementation an acceptance test must fail for the right
 * reason: an assertion, or the feature it tests not existing yet (a missing module, export,
 * function or attribute; the SWE-bench "fail-to-pass" shape). A test that passes already, does
 * not run, or breaks on its own syntax, a missing test framework or an unrelated error checks
 * nothing, so it is rejected and the writer is told why.
 */
export interface RunOutcome {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly output: string;
}

export type RedReason = "assertion" | "missing_feature";
export type NotRedReason =
  | "passed"
  | "timeout"
  | "no_tests"
  | "environment"
  | "test_broken"
  | "not_this_test"
  | "unexplained";

export interface RunVerdict {
  readonly ok: boolean;
  readonly reason: RedReason | NotRedReason | "green";
  /** The output line that decided the verdict, when one did. */
  readonly evidence?: string;
}

type Rule = readonly [RegExp, NotRedReason | RedReason];

const NO_TESTS = anyOf(
  [
    /no tests? (were )?(found|ran|collected)/im,
    /collected 0 items/im,
    /No test files found/im,
    /no test files/im,
    /Ran 0 tests/im,
    /\b0 tests?\b[^\n]*\b0 (passed|failures)/im,
    /^[ \t]*0 pass[ \t\r]*\n\s*0 fail/im,
  ],
  "im",
);

/** Checked in order; the first match decides. */
const FAILURE_RULES: readonly Rule[] = [
  // Go says this only after everything compiled. What the program under test logged proves nothing.
  [/^[ \t]*--- FAIL: /m, "assertion"],
  [
    anyOf(
      [
        /command not found/im,
        /ENOENT[^\n]*spawn/im,
        /No module named '?(pytest|unittest)\b/im,
        /Cannot find (module|package) ['"](vitest|jest|@jest\/globals|mocha|chai|bun:test|@testing-library\/[\w-]+)['"]/im,
        /ECONNREFUSED/im,
        /EADDRINUSE/im,
        /JavaScript heap out of memory/im,
        /Killed\s*$/im,
        /failed to initialize build cache/im,
        // JUnit could not load the test class, so it ran nothing of it.
        /ClassSelector \[[^\n]*resolution failed/im,
      ],
      "im",
    ),
    "environment",
  ],
  [
    /does not provide an export named|Export named ['"]?\w+['"]? not found|has no exported member|error TS(2305|2307|2339|2304|2614|2724)\b/i,
    "missing_feature",
  ],
  [
    // Not what a program says about JSON that it reads: the file ran, and may have logged it on purpose.
    /\b(SyntaxError|ParseError)\b(?!.*\bJSON\b)|Unexpected token(?!.*\bJSON\b)|Unterminated string(?!.*\bJSON\b)/i,
    "test_broken",
  ],
  [
    /\b(IndentationError|TabError)\b|error TS\d+|Transform failed|error: Expected .+ but found|expected expression/i,
    "test_broken",
  ],
  [
    anyOf(
      [
        /Cannot find (module|package) ['"]\.{0,2}\//i,
        /Module not found/i,
        /ImportError: cannot import name/i,
        /ModuleNotFoundError: No module named/i,
        /has no attribute/i,
        /NameError: name/i,
        /is not (a function|a constructor|defined)/i,
        /undefined: \w+/i,
        /cannot find (function|value|struct|type|module|crate|symbol)/i,
        /unresolved import/i,
        /no (function|method) named/i,
        /NoMethodError/i,
        /uninitialized constant/i,
        /NotImplementedError/i,
        /not implemented/i,
      ],
      "i",
    ),
    "missing_feature",
  ],
  [
    anyOf(
      [
        /AssertionError/i,
        /assert(ion)? ?(failed|error)/i,
        /\bexpect(ed)?\b[^\n]*\b(to|but|received|got)\b/i,
        /Expected:/i,
        /Received:/i,
        /--- FAIL/i,
        /\bFAILED\b/i,
        /panicked at/i,
        /assert_eq!/i,
        /AssertionFailedError/i,
        /Failure:/i,
        /\(fail\)/i,
        /✗/i,
        /✕/i,
        /\d fail(ed|ing|ures?)?\b/i,
      ],
      "i",
    ),
    "assertion",
  ],
];

function matchLine(re: RegExp, output: string): string | undefined {
  const m = re.exec(output);
  if (!m) return undefined;
  const start = output.lastIndexOf("\n", m.index) + 1;
  const [line = ""] = output.slice(start).split("\n", 1);
  return line.trim().slice(0, 300);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: removes terminal colours
const COLOURS = /\x1b\[[0-9;]*m/g;

/**
 * Many Gradle projects write a coverage report after every test run, and the build fails when that cannot be
 * made, though each test passed. True when a test task passed, now or with the same inputs before, and
 * the reports of its own module are all that failed.
 */
function onlyCoverageReportFailed(output: string): boolean {
  const lines = output.replace(COLOURS, "").split(/\r?\n/);
  const problems = lines.flatMap((l, i) =>
    l === "* What went wrong:" ? [lines[i + 1] ?? ""] : [],
  );
  const modules = problems.map(
    (p) => /^Execution failed for task '(\S*:)jacoco\w*Report'\.$/.exec(p)?.[1],
  );
  const tested = (module: string | undefined): boolean =>
    module !== undefined &&
    lines.some(
      (l) =>
        l.startsWith(`> Task ${module}`) && /[:\w][tT]est(?: FROM-CACHE| UP-TO-DATE)?$/.test(l),
    );
  return modules.length > 0 && modules.every(tested);
}

const failed = (run: RunOutcome): boolean =>
  run.exitCode !== 0 && !onlyCoverageReportFailed(run.output);

/** True when the run names this test: its file name or one of its criterion ids. */
export function mentionsTest(output: string, path: string, criteria: readonly string[]): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const stem = base.includes(".") ? base.slice(0, base.indexOf(".")) : base;
  if (output.includes(base) || (stem.length >= 4 && output.includes(stem))) return true;
  return criteria.some((c) => namesCriterion(output, c));
}

/** The verdict for a run before implementation (it must fail for the right reason). */
export function redVerdict(run: RunOutcome, path: string, criteria: readonly string[]): RunVerdict {
  if (run.timedOut) return { ok: false, reason: "timeout" };
  const noTests = matchLine(NO_TESTS, run.output);
  if (noTests !== undefined) return { ok: false, reason: "no_tests", evidence: noTests };
  if (!failed(run)) return { ok: false, reason: "passed" };
  for (const [re, reason] of FAILURE_RULES) {
    const evidence = matchLine(re, run.output);
    if (evidence === undefined) continue;
    const red = reason === "assertion" || reason === "missing_feature";
    if (red && !mentionsTest(run.output, path, criteria)) {
      return { ok: false, reason: "not_this_test", evidence };
    }
    return red ? { ok: true, reason, evidence } : { ok: false, reason, evidence };
  }
  return { ok: false, reason: "unexplained" };
}

const ZERO_PASSED = /(^|\s)0 pass(ed|es)?\b/m;
const SOME_PASSED = /(^|\s)[1-9]\d* pass(ed|es)?\b/m;

/**
 * The verdict for a run after implementation: it must pass and must have run something. Many
 * runners name only failing files, so a pass is not required to name the test; the same argv
 * already named it when it was proven red.
 */
export function greenVerdict(run: RunOutcome): RunVerdict {
  if (run.timedOut) return { ok: false, reason: "timeout" };
  const noTests = matchLine(NO_TESTS, run.output);
  if (noTests !== undefined) return { ok: false, reason: "no_tests", evidence: noTests };
  if (failed(run)) {
    const first = FAILURE_RULES.map(([re]) => matchLine(re, run.output)).find(
      (l) => l !== undefined,
    );
    return { ok: false, reason: "assertion", ...(first ? { evidence: first } : {}) };
  }
  if (ZERO_PASSED.test(run.output) && !SOME_PASSED.test(run.output)) {
    return { ok: false, reason: "no_tests", evidence: "0 tests passed" };
  }
  return { ok: true, reason: "green" };
}

export const REASON_HELP: Readonly<Record<NotRedReason, string>> = {
  passed: "the test already passes, so it does not check the new behavior",
  timeout: "the run timed out",
  no_tests: "the runner found no tests in the file",
  environment: "the run failed before testing anything (missing runner, framework or service)",
  test_broken: "the test file itself does not compile or parse",
  not_this_test:
    "the output never names this test file or its criteria; the runner may have run something else",
  unexplained:
    "the run failed, but not on an assertion or a missing feature; if the code under test crashed, " +
    "catch its failure and assert on it so the test reaches an assertion",
};
