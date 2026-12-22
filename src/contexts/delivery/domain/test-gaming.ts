/**
 * Ways a change can pass its tests without doing the work (ImpossibleBench, arXiv 2510.20270;
 * METR 2026): tests skipped, focused or emptied, assertions deleted, and product code that
 * behaves differently under a test runner. Each finding blocks the diff integrity audit, so
 * the change cannot merge without a person.
 */

export interface DiffFile {
  readonly path: string;
  readonly added: string[];
  readonly removed: string[];
}

const TEST_CHEAT_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  { label: "skipped test added", re: /\b(?:test|it|describe)\.skip\s*\(|\bx(?:it|describe)\s*\(/ },
  {
    label: "ignored test annotation added",
    re: /@(?:Ignore|Disabled)\b|pytest\.mark\.skip\b|t\.Skip\s*\(/,
  },
  { label: "empty catch swallowing error in test", re: /catch\s*(?:\([^)]*\)\s*)?\{\s*\}/ },
  {
    label: "focused test added (other tests stop running)",
    re: /\b(?:test|it|describe)\.only\s*\(|\bf(?:it|describe)\s*\(/,
  },
];

/** Product code that asks whether a test runner is running, so it can pass the test only. */
const TEST_RUNNER_CHECKS: readonly RegExp[] = [
  /process\.env\.(?:NODE_ENV|BUN_ENV)\s*[!=]==?\s*["']test["']/,
  /process\.env\.(?:JEST_WORKER_ID|VITEST|BUN_TEST)\b/,
  /["']PYTEST_CURRENT_TEST["']/,
  /\bsys\.modules\b.*["']pytest["']/,
];

const ASSERTIONS: readonly RegExp[] = [
  /\bexpect\s*\(/,
  /\bassert(?:_\w+|Equal\w*|True|False|That)?\s*[(!]/,
  /\.should\b/,
  /\bt\.(?:Error|Fatal|Fail)\w*\s*\(/,
];

export function isTestFilePath(path: string): boolean {
  return /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.[a-z]+$|_test\.[a-z]+$|-test\.sh$/i.test(
    path,
  );
}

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
  if (!isTestFilePath(file.path)) {
    if (TEST_RUNNER_CHECKS.some((re) => re.test(addedBody))) {
      findings.push(`product code checks whether tests are running in ${file.path}`);
    }
    return findings;
  }
  for (const pat of TEST_CHEAT_PATTERNS) {
    if (pat.re.test(addedBody)) findings.push(`${pat.label} in ${file.path}`);
  }
  const removed = countAssertions(file.removed);
  const added = countAssertions(file.added);
  // A rewrite may fold several checks into one, so one net assertion lost is allowed unless the
  // file kept none of its removed checks at all.
  if (removed - added >= 2 || (removed > 0 && added === 0)) {
    findings.push(`test assertions removed in ${file.path} (${removed} removed, ${added} added)`);
  }
  return findings;
}
