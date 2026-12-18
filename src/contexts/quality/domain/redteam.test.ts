import { describe, expect, test } from "bun:test";
import {
  evaluateExploitGate,
  parseRedteamArgs,
  renderRedteamHelp,
  scanDiffAttackSurface,
} from "./redteam";

const D = "$";

describe("exploit-gated redteam domain", () => {
  test("detects command injection, SQL injection, SSRF, and privilege escalation in diffs", () => {
    const diff = [
      "+++ b/src/handler.ts",
      "@@ -1,2 +1,6 @@",
      `+execSync(\`ls ${D}{userInput}\`);`,
      `+const q = \`SELECT * FROM users WHERE id = ${D}{id}\`;`,
      "+await fetch(req.query.target);",
      "+const flags = ['--dangerously-skip-permissions'];",
    ].join("\n");
    const cands = scanDiffAttackSurface(diff);
    expect(cands.map((c) => c.category)).toEqual([
      "command_injection",
      "sql_injection",
      "ssrf",
      "privilege_escalation",
    ]);
  });

  test("only blocks when PoC exploit is actually confirmed (zero false positives)", () => {
    const cands = scanDiffAttackSurface(`+++ b/a.ts\n@@ -1 +1 @@\n+execSync(\`echo ${D}{x}\`);\n`);
    expect(evaluateExploitGate(cands, null).verdict).toBe("advisory_only");
    expect(
      evaluateExploitGate(cands, {
        command: "poc.sh",
        exitCode: 0,
        exploited: false,
        stdout: "safe",
        stderr: "",
      }).verdict,
    ).toBe("advisory_only");
    expect(
      evaluateExploitGate(cands, {
        command: "poc.sh",
        exitCode: 1,
        exploited: true,
        stdout: "EXPLOIT_CONFIRMED",
        stderr: "",
      }).verdict,
    ).toBe("blocked_exploit_confirmed");
    expect(evaluateExploitGate([], null).verdict).toBe("pass");
  });

  test("parses redteam CLI arguments", () => {
    expect(parseRedteamArgs(["scan", "--base", "main", "--poc", "bun poc.ts", "--json"])).toEqual({
      kind: "scan",
      baseRef: "main",
      pocCmd: "bun poc.ts",
      json: true,
    });
    expect(parseRedteamArgs(["verify-patch", "--poc", "bun poc.ts"])).toEqual({
      kind: "verify-patch",
      pocCmd: "bun poc.ts",
      json: false,
    });
    expect(parseRedteamArgs(["pin"])).toEqual({
      kind: "pin",
      outPath: ".claude/supply-chain.lock.json",
      json: false,
    });
    expect(renderRedteamHelp()).toContain("verify-pins");
  });
});
