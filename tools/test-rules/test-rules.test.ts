import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTestRuleViolations, safePaths } from "./test-rules";

const root = mkdtempSync(join(tmpdir(), "test-rules-"));
mkdirSync(join(root, "scripts"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The shape of the suite locked on #9277: seeds its repos with plain `git push`, no isolation. */
const FAILING_9277 = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
git init -q --bare "$TMP/origin.git"
git clone -q "$TMP/origin.git" "$TMP/work"
git -C "$TMP/work" commit -q --allow-empty -m init
git -C "$TMP/work" push -q origin HEAD:main
(cd "$TMP/work" && git push -q origin HEAD:stale)
echo "PASS: 13"
`;

const CLEAN = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate
setup_test_env "sw-clean-test"
trap 'cleanup_test_env; sw_test_teardown' EXIT
assert_eq "works" "1" "1"
print_test_results
`;

function put(rel: string, text: string): string {
  writeFileSync(join(root, rel), text);
  return rel;
}

describe("test-rules: the rules for test files on named files (#9280)", () => {
  test("the failing suite from #9277 has the F10, TEST-ISOLATION and TEST-COMPLETION findings", async () => {
    const file = put("scripts/sw-pr-push-stale-branch-test.sh", FAILING_9277);
    const found = await findTestRuleViolations([file], root);
    const f10 = found.filter((f) => f.startsWith("F10-bash-github-writes "));
    expect(f10.map((f) => f.split(" — ")[0])).toEqual([
      `F10-bash-github-writes ${file}:10`,
      `F10-bash-github-writes ${file}:11`,
    ]);
    expect(
      found.some((f) => f.startsWith(`TEST-ISOLATION ${file} — add \`sw_test_isolate\``)),
    ).toBe(true);
    expect(found.some((f) => f.startsWith(`TEST-ISOLATION ${file}:6 — EXIT trap`))).toBe(true);
    expect(found.some((f) => f.startsWith(`TEST-COMPLETION ${file}`))).toBe(true);
  });

  test("a suite that follows the rules has no findings", async () => {
    const file = put("scripts/sw-clean-test.sh", CLEAN);
    expect(await findTestRuleViolations([file], root)).toEqual([]);
  });

  test("suite rules apply only to bash suites; ast-grep rules apply to every scanned file", async () => {
    const helper = put("scripts/helper.sh", "#!/usr/bin/env bash\ngit push origin main\n");
    const found = await findTestRuleViolations([helper], root);
    expect(found.map((f) => f.split(" — ")[0])).toEqual([`F10-bash-github-writes ${helper}:2`]);
  });

  test("only safe repo-relative paths to existing files are read", () => {
    put("scripts/sw-clean-test.sh", CLEAN);
    const args = [
      "--",
      "--strict",
      "",
      "/etc/passwd",
      "../etc/passwd",
      "scripts/../scripts/sw-clean-test.sh",
      "scripts/missing-test.sh",
      "scripts",
      "scripts/sw-clean-test.sh",
    ];
    expect(safePaths(args, root)).toEqual(["scripts/sw-clean-test.sh"]);
  });

  test("no files is no findings", async () => {
    expect(await findTestRuleViolations([], root)).toEqual([]);
  });
});
