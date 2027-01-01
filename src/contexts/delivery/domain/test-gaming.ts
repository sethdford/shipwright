/**
 * Ways a change can pass its tests without doing the work (ImpossibleBench, arXiv 2510.20270;
 * METR 2026): tests skipped, focused or emptied, assertions deleted, and product code that
 * behaves differently under a test runner. Each finding blocks the diff integrity audit, so
 * the change cannot merge without a person.
 */

import { testCheats } from "../../../shared/kernel/test-cheats";
import { isTestPath, mayBeTestFile } from "../../../shared/kernel/test-path";

export interface DiffFile {
  readonly path: string;
  readonly added: string[];
  readonly removed: string[];
}

/** Product code that asks whether a test runner is running, so it can pass the test only. */
const TEST_RUNNER_CHECKS: readonly RegExp[] = [
  /process\.env\.(?:NODE_ENV|BUN_ENV)\s*[!=]==?\s*["']test["']/,
  /process\.env\.(?:JEST_WORKER_ID|VITEST|BUN_TEST)\b/,
  /["']PYTEST_CURRENT_TEST["']/,
  /\bsys\.modules\b.*["']pytest["']/,
  /\btesting\.Testing\(\)/,
  /\bcfg!\(test\)/,
];

const ASSERTIONS: readonly RegExp[] = [
  /\bexpect\s*\(/,
  /\bassert(?:_\w+|Equal\w*|True|False|That)?\s*[(!]/,
  /\b(?:assert\.\w+|require\.[A-Z]\w*)\s*\(/,
  // Python's own statement has no bracket.
  /^\s*assert\s+[^\s=]/,
  /\.should\b/,
  /\bt\.(?:Error|Fatal|Fail)\w*\s*\(/,
];

/** Splits a unified diff into files with their added and removed lines. */
export function parseDiffFiles(diffText: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let oldPath = "";
  for (const line of diffText.split("\n")) {
    const from = /^---\s+a\/(.+)$/.exec(line);
    if (from?.[1]) oldPath = from[1];
    if (line.startsWith("--- ")) continue;
    const header = /^\+\+\+\s+(?:b\/(.+)|\/dev\/null)$/.exec(line);
    if (header) {
      current = { path: header[1] ?? oldPath, added: [], removed: [] };
      files.push(current);
      oldPath = "";
      continue;
    }
    if (line.startsWith("diff --git")) current = null;
    else if (current && line.startsWith("+")) current.added.push(line.slice(1));
    else if (current && line.startsWith("-")) current.removed.push(line.slice(1));
  }
  return files;
}

function countAssertions(lines: readonly string[]): number {
  return lines.filter((l) => ASSERTIONS.some((re) => re.test(l))).length;
}

/** Findings that should stop the change from merging without a person. */
export function testGamingFindings(file: DiffFile): string[] {
  const findings: string[] = [];
  const addedBody = file.added.join("\n");
  if (!isTestPath(file.path) && !mayBeTestFile(file.path)) {
    if (TEST_RUNNER_CHECKS.some((re) => re.test(addedBody))) {
      findings.push(`product code checks whether tests are running in ${file.path}`);
    }
    return findings;
  }
  for (const cheat of testCheats(addedBody)) findings.push(`${cheat} in ${file.path}`);
  const removed = countAssertions(file.removed);
  const added = countAssertions(file.added);
  // A rewrite may fold several checks into one, so one net assertion lost is allowed unless the
  // file kept none of its removed checks at all.
  if (removed - added >= 2 || (removed > 0 && added === 0)) {
    findings.push(`test assertions removed in ${file.path} (${removed} removed, ${added} added)`);
  }
  return findings;
}
