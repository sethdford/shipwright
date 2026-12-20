import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, trackedFiles } from "./rule-catalog";
import { logicalLines, SUITE_GLOBS } from "./test-isolation";

/**
 * Bash test completion-line rule (#8654). The differential test gate
 * (`scripts/lib/test-gate-baseline.sh`) recognizes a finished suite only when
 * its log ends with the canonical completion line (`All <N> tests passed` or
 * `<F> of <T> tests failed`, emitted by `print_test_results` in
 * `scripts/lib/test-helpers.sh`). Suites without one always yield
 * `suite::INCOMPLETE` and block convergence on repos with pre-existing failures.
 */
const PASS_COMPLETION =
  /All\s+(?:\$\{?[A-Za-z_]\w*\}?|\d+)\s+tests?\s+passed(?:["'\s$]|\\x1b|\$\{?RESET|$)/;
const FAIL_COMPLETION =
  /(?:\$\{?[A-Za-z_]\w*\}?|\d+)\s+of\s+(?:\$\{?[A-Za-z_]\w*\}?|\d+)\s+tests?\s+failed/;

export function findCompletionViolations(file: string, text: string): string[] {
  const lines = logicalLines(text);
  let callsHelper = false;
  let hasPassLine = false;
  let hasFailLine = false;

  for (const l of lines) {
    if (/(?:^|[\s;&|(])print_test_results(?=$|[\s;&|)])/.test(l.code)) {
      callsHelper = true;
      break;
    }
    if (PASS_COMPLETION.test(l.stripped)) hasPassLine = true;
    if (FAIL_COMPLETION.test(l.stripped)) hasFailLine = true;
  }

  if (callsHelper || (hasPassLine && hasFailLine)) return [];
  return [
    `TEST-COMPLETION ${file} — suite must call \`print_test_results\` or emit both \`  All $TOTAL tests passed\` and \`  $FAIL of $TOTAL tests failed\` for the differential test gate (#8654).`,
  ];
}

export async function scan(root = ROOT): Promise<string[]> {
  const files = (await trackedFiles(root)).filter((f) =>
    SUITE_GLOBS.some((g) => new Bun.Glob(g).match(f)),
  );
  return files.flatMap((f) => findCompletionViolations(f, readFileSync(join(root, f), "utf8")));
}

if (import.meta.main) {
  const found = await scan();
  for (const f of found) console.error(f);
  process.exit(found.length ? 1 : 0);
}
