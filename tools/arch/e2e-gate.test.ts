import { describe, expect, test } from "bun:test";
import { checkE2eGateRatchet, scanSuiteSource } from "./e2e-gate";

describe("W2-20 e2e-gate real-service detector (#8611)", () => {
  test("comment lines and source-text assertions give no findings", () => {
    const src = `#!/usr/bin/env bash
# gh issue create --title "example"
# claude -p "hello"
if grep -q 'gh issue create' scripts/sw-loop.sh; then
  assert_contains "mentions api.anthropic.com" "$out" "api.anthropic.com"
fi
assert_eq "multi-line assertion" "expected" \\
  "$(classify "HTTP 404 https://api.github.com/repos/o/r/issues/1")"
echo "never calls claude -p here"
`;
    expect(scanSuiteSource("scripts/sw-clean-test.sh", src)).toEqual([]);
  });

  test("executed gh issue create with no mock and no SHIPWRIGHT_E2E_REAL gives a finding", () => {
    const src = `#!/usr/bin/env bash
set -euo pipefail
gh issue create --title "boom" --body "real call"
`;
    const findings = scanSuiteSource("scripts/sw-bad-test.sh", src);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.line).toBe(3);

    const violations = checkE2eGateRatchet(findings, {});
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(
      "gate this suite on SHIPWRIGHT_E2E_REAL=1 or mock its binaries",
    );
  });

  test("same gh issue create line with a mock on PATH gives no finding", () => {
    const src = `#!/usr/bin/env bash
set -euo pipefail
mkdir -p "$TMP/bin"
cat > "$TMP/bin/gh" <<'EOF'
#!/usr/bin/env bash
echo "mock"
EOF
chmod +x "$TMP/bin/gh"
export PATH="$TMP/bin:$PATH"
gh issue create --title "mocked"
`;
    expect(scanSuiteSource("scripts/sw-mocked-test.sh", src)).toEqual([]);
  });

  test("suite checking SHIPWRIGHT_E2E_REAL gives no finding", () => {
    const src = `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${SHIPWRIGHT_E2E_REAL:-}" != "1" ]]; then
  exit 0
fi
claude -p "Reply OK" --max-turns 1
`;
    expect(scanSuiteSource("scripts/sw-gated-test.sh", src)).toEqual([]);
  });

  test("ratchet rejects baseline growth and enforces baseline tightening", () => {
    const finding = [
      { file: "scripts/sw-x-test.sh", line: 10, reason: "unguarded `claude -p` call" },
    ];
    expect(checkE2eGateRatchet(finding, { "scripts/sw-x-test.sh": 1 })).toEqual([]);
    expect(checkE2eGateRatchet(finding, {})).toHaveLength(1);
    expect(checkE2eGateRatchet([], { "scripts/sw-x-test.sh": 1 })[0]).toContain("tighten baseline");
  });
});
