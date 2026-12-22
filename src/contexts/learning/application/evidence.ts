import { anyOf } from "../../../shared/kernel/text";

// Bounds, normalizes and cleans the text a classifier sees. This is the only place input is
// prepared, so the domain rules can assume short, plain-text, bounded lines.

/** Matches bash's `tail -200` in daemon-failure.sh (classify_failure). */
export const MAX_EVIDENCE_LINES = 200;
/** A single line longer than this is truncated. A 1 MB JSON line must not reach the regexes whole. */
export const MAX_EVIDENCE_LINE_CHARS = 4096;

// Colour codes. helpers.sh only strips them when NO_COLOR is set, so real logs carry them.
const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, "g");
// `gh run view --log-failed` prefixes every line with `job<TAB>step<TAB>timestamp`, sometimes with a BOM.
const GH_PREFIX = /^([^\t\n]*\t[^\t\n]*)\t\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;
// A loop commit subject, `[branch sha] loop: ...`. Its branch name comes from issue titles.
const LOOP_COMMIT = /^\[[^\]\n]+\][ \t]*loop:/;
// Model-written analysis and pipeline progress markers. Their prose is not evidence of what failed.
// Written the same way as the awk in bash (_DAEMON_DROP_PROSE): any first token, no counted or Unicode classes.
const MODEL_PROSE = anyOf(
  [
    /^[ \t]*(?:[^ \t]+[ \t]+)?(?:failure analyzed|failure diagnosis|analyzing failure)(?:[^a-z0-9_]|$)/i,
    /^[ \t]*(?:[^ \t]+[ \t]*)?▸/i,
  ],
  "i",
);

// Test-runner output (#8696, #8722). A test's title and its console output are written by whoever wrote the test,
// so "✕ API Error: 401 when token missing" or "(fail) not logged in" says nothing about why the run failed.
// A small explicit list, the same in bash (daemon-failure.sh, _DAEMON_DROP_TEST_OUTPUT):
// - closed markdown code fences (``` ... ```) and closed shell xtrace heredocs (+ ... <<EOF ... EOF);
// - bun `(fail) `, `(pass) `, `(skip) `, `(todo) ` and the single console/error line (+ stack frames) above it;
// - vitest/node:test/jest `✕ ✓ √ ✔ ✖` and a space; vitest's indented `×` result;
// - jest's indented `  ● ` failing test block (blank + indented lines until a column-0 non-blank line;
//   column-0 `● ` is Claude Code's and is kept);
// - mocha's indented `  1) suite` up to the title ending in `:` (ended early by `gh auth status` `X ` / `- The token in `);
// - jest `console.log|error|warn|info|debug`, vitest `stderr | `/`stdout | `, or `gh mock stderr:` headers;
// - cargo `thread '...' panicked at`, vitest ` FAIL  file > test` / `⎯⎯ Unhandled`, pytest `----- Captured ...`.
// Literal glyphs, never a character class, so both locales agree.
const BUN_RESULT = /^[ \t]*\((?:fail|pass|skip|todo)\) /;
const TEST_TITLE = /^[ \t]*[✕✓√✔✖] |^[ \t]+× /;
const JEST_FAIL = /^[ \t]+● /;
const MOCHA_TITLE = /^[ \t]+\d+\) /;
const MOCHA_BREAK = /^[ \t]+(?:X |- The token in )/;
const JEST_CONSOLE = /^[ \t]*console\.(?:log|error|warn|info|debug)[ \t]*$/;
const VITEST_OUTPUT =
  /^(?:stderr|stdout) \| |^(?:gh|claude|api|git) mock (?:stderr|stdout):[ \t]*$/i;
const CARGO_PANIC = /^thread '[^'\n]*' panicked at /;
const VITEST_FAIL = /^ ?FAIL {2}[^ \t].* (?:> |\[ )|^(?:⎯)+ Unhandled (?:Rejection|Error)/;
const PYTEST_CAPTURED = /^-----+ Captured (?:stdout|stderr|log) /;
const PYTEST_END =
  /^(?:-----|=====|___|FAILED |ERROR [^ \t]+::|\d+ (?:failed|passed|error)[^\n]{0,120} in \d)/;
const BLANK = /^[ \t]*$/;
const FENCE_OPEN = /^[ \t]*```/;
const FENCE_CLOSE = /^[ \t]*```[ \t]*$/;
const XTRACE_HEREDOC = /^\+ [^\n]*<<-?['"]?([A-Za-z_]\w*)['"]?[ \t]*$/;

/** Drops closed markdown code fences and closed shell xtrace heredocs; unclosed ones are preserved. */
function dropClosedFences(lines: readonly string[]): string[] {
  const out: string[] = [];
  let buf: string[] | null = null;
  let closing: "fence" | string | null = null;
  for (const line of lines) {
    if (buf !== null) {
      buf.push(line);
      const closed = closing === "fence" ? FENCE_CLOSE.test(line) : line.trimEnd() === closing;
      if (closed) {
        buf = null;
        closing = null;
      }
      continue;
    }
    const heredoc = XTRACE_HEREDOC.exec(line);
    if (FENCE_OPEN.test(line)) {
      buf = [line];
      closing = "fence";
    } else if (heredoc?.[1]) {
      buf = [line];
      closing = heredoc[1];
    } else {
      out.push(line);
    }
  }
  if (buf !== null) out.push(...buf);
  return out;
}

/** Drops the console/error line (+ stack frames) immediately above a bun `(fail)`/`(pass)` result line. */
function popBunTestOutput(kept: string[]): void {
  let tail = kept.at(-1);
  while (tail !== undefined && /^[ \t]+at /.test(tail)) {
    kept.pop();
    tail = kept.at(-1);
  }
  if (tail !== undefined && !BLANK.test(tail)) kept.pop();
}

type RunnerMode =
  "none" | "mocha" | "jest" | "jest_fail" | "console" | "panic" | "vitest" | "pytest";

function staysInMode(mode: RunnerMode, line: string): boolean {
  if (mode === "jest") return /^[ \t]+[^ \t]/.test(line);
  if (mode === "jest_fail") return BLANK.test(line) || /^[ \t]/.test(line);
  if (mode === "console") return !BLANK.test(line);
  if (mode === "panic") return !/^(?:note|error|stack backtrace):/.test(line) && !BLANK.test(line);
  if (mode === "vitest") return !/^ ❯ /.test(line) && !BLANK.test(line);
  if (mode === "pytest") return !PYTEST_END.test(line);
  return false;
}

function nextMode(line: string): RunnerMode {
  if (JEST_CONSOLE.test(line)) return "jest";
  if (JEST_FAIL.test(line)) return "jest_fail";
  if (VITEST_OUTPUT.test(line)) return "console";
  if (CARGO_PANIC.test(line)) return "panic";
  if (VITEST_FAIL.test(line)) return "vitest";
  if (PYTEST_CAPTURED.test(line)) return "pytest";
  if (MOCHA_TITLE.test(line)) return "mocha";
  return "none";
}

/** The text without test-runner output (titles, closed fences/heredocs, and the blocks listed above). */
export function dropTestTitles(text: string): string {
  const kept: string[] = [];
  let mode: RunnerMode = "none";
  for (const line of dropClosedFences(text.split("\n"))) {
    if (mode === "mocha" && /^[ \t]+[^ \t]/.test(line) && !MOCHA_BREAK.test(line)) {
      if (/:[ \t]*$/.test(line)) mode = "none";
      continue;
    }
    if (mode !== "none" && staysInMode(mode, line)) continue;
    mode = nextMode(line);
    if (mode !== "none") continue;
    if (BUN_RESULT.test(line)) popBunTestOutput(kept);
    else if (!TEST_TITLE.test(line)) kept.push(line);
  }
  return kept.join("\n");
}

// A byte-order mark at the start of a line, and the line breaks JavaScript's `m` flag honours but grep does
// not: a lone CR (progress bars), U+2028 and U+2029. They become real line breaks, as in bash.
const BOM = /^\uFEFF/;
const INNER_BREAK = /[\r\u2028\u2029]/g;

/** Plain text of one line: colour codes, the gh prefix, a BOM and a trailing CR removed. */
export function normalizeLine(line: string): string {
  return line.replace(ANSI, "").replace(GH_PREFIX, "").replace(/\r$/, "").replace(BOM, "");
}

/**
 * Last MAX_EVIDENCE_LINES lines, each cut to MAX_EVIDENCE_LINE_CHARS, then normalized, then with
 * model prose and loop commit lines dropped. A gh job/step change inserts a blank line so an open
 * test-output block in one step cannot hide a real failure in the next (#8714).
 */
export function boundEvidence(text: string): string {
  const lines = text.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  const out: string[] = [];
  let prevStep: string | null = null;
  for (const raw of lines.slice(-MAX_EVIDENCE_LINES)) {
    const clean = raw.slice(0, MAX_EVIDENCE_LINE_CHARS).replace(ANSI, "");
    const step = GH_PREFIX.exec(clean)?.[1] ?? null;
    if (step !== null && prevStep !== null && step !== prevStep) out.push("");
    prevStep = step;
    const stripped = clean.replace(GH_PREFIX, "").replace(/\r$/, "").replace(BOM, "");
    for (const part of stripped.split(INNER_BREAK)) {
      if (!MODEL_PROSE.test(part) && !LOOP_COMMIT.test(part)) out.push(part);
    }
  }
  return out.join("\n");
}
