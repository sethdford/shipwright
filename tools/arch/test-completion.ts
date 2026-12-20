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
const SHADOWED_ASSERT = /^\s*(?:function\s+)?assert_(?:pass|fail)\s*\(\s*\)/;
const BSD_FIRST_STAT = /\bstat\s+-f\b[^|\n]*\|\|\s*stat\s+-c\b/;

/** Forbids bash suites that source test-helpers.sh from redefining assert_pass/assert_fail (#8623). */
export function findShadowedAssertViolations(file: string, text: string): string[] {
  if (!text.includes("test-helpers.sh")) return [];
  const violations: string[] = [];
  for (const l of logicalLines(text)) {
    if (SHADOWED_ASSERT.test(l.code)) {
      violations.push(
        `TEST-ASSERT ${file}:${l.line} — do not redefine assert_pass/assert_fail when sourcing test-helpers.sh (silent-pass risk, #8623).`,
      );
    }
  }
  return violations;
}

/** Forbids BSD-first `stat -f ... || stat -c ...` chains (Linux stat -f prints filesystem info, #8650). */
export function findBsdFirstStatViolations(file: string, text: string): string[] {
  const violations: string[] = [];
  for (const l of logicalLines(text)) {
    if (BSD_FIRST_STAT.test(l.code)) {
      violations.push(
        `F11-STAT ${file}:${l.line} — BSD-first \`stat -f ... || stat -c ...\` fails silently on Linux; put GNU \`stat -c\` first (#8650).`,
      );
    }
  }
  return violations;
}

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
  const tracked = await trackedFiles(root);
  const suiteFiles = tracked.filter((f) => SUITE_GLOBS.some((g) => new Bun.Glob(g).match(f)));
  const bashFiles = tracked.filter((f) => f.startsWith("scripts/") && f.endsWith(".sh"));
  return [
    ...suiteFiles.flatMap((f) => {
      const content = readFileSync(join(root, f), "utf8");
      return [...findCompletionViolations(f, content), ...findShadowedAssertViolations(f, content)];
    }),
    ...bashFiles.flatMap((f) => findBsdFirstStatViolations(f, readFileSync(join(root, f), "utf8"))),
  ];
}

if (import.meta.main) {
  const found = await scan();
  for (const f of found) console.error(f);
  process.exit(found.length ? 1 : 0);
}
