import { describe, expect, test } from "bun:test";
import { findCompletionViolations } from "./test-completion";

describe("test-completion arch rule (#8654)", () => {
  test("accepts suites that call print_test_results", () => {
    const script = `#!/usr/bin/env bash\nsource "$SCRIPT_DIR/lib/test-helpers.sh"\nsw_test_isolate\nprint_test_results\n`;
    expect(findCompletionViolations("scripts/sw-a-test.sh", script)).toEqual([]);
  });

  test("accepts suites that emit both canonical pass and fail completion lines", () => {
    const script = `#!/usr/bin/env bash
if [[ "$FAIL" -eq 0 ]]; then
  echo -e "  \${GREEN}All \${TOTAL} tests passed\${RESET}"
else
  echo -e "  \${RED}\${FAIL} of \${TOTAL} tests failed\${RESET}"
fi
`;
    expect(findCompletionViolations("scripts/sw-b-test.sh", script)).toEqual([]);
  });

  test("rejects suites without a completion line", () => {
    const script = `#!/usr/bin/env bash\necho "PASS: $PASS"\necho "FAIL: $FAIL"\n`;
    const found = findCompletionViolations("scripts/sw-c-test.sh", script);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("TEST-COMPLETION");
  });

  test("ignores commented-out print_test_results", () => {
    const script = `#!/usr/bin/env bash\n# print_test_results\necho "done"\n`;
    expect(findCompletionViolations("scripts/sw-d-test.sh", script)).toHaveLength(1);
  });
});
