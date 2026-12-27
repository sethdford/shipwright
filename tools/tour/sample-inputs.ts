/** Input files for the checking and proving commands: one that is fine, one that is not. */
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const RECEIPT = {
  ...{ schema: 1, runId: "run-1", issueNumber: "1", branch: "feat/reaches", baseBranch: "main" },
  ...{ commitSha: "deadbeef12345678", generatedAt: "2026-12-18T12:00:00Z" },
  sizing: { tier: "S", topology: "solo", roles: ["builder"], attempts: 1 },
  verification: {
    ...{ testCommand: "bun test", testsPassed: true, diffAuditPassed: true, diffBlocking: [] },
    ...{ reviewApproved: true, appProofStatus: "pass" },
  },
  mutation: { scorePct: 90, killed: 9, survived: 1, total: 10, verdict: "pass" },
};

const smt = (claim: string) =>
  `(set-logic QF_LIA)\n(declare-const x Int)\n(assert (> x 0))\n(assert ${claim})\n(check-sat)\n`;

export const INPUTS: Readonly<Record<string, string>> = {
  "samples/change.diff":
    "diff --git a/calc.ts b/calc.ts\n--- a/calc.ts\n+++ b/calc.ts\n@@ -1 +1,2 @@\n export const add = (a: number, b: number): number => a + b;\n+export const sub = (a: number, b: number): number => a - b;\n",
  "samples/receipt.json": json(RECEIPT),
  "samples/true.smt2": smt("(< x 0)"),
  "samples/false.smt2": smt("(< x 9)"),
  "samples/divide.ts":
    "export function share(total: number, people: number): number {\n  return total / people;\n}\n",
  "samples/copy.c":
    "#include <string.h>\nvoid copy(char *in) {\n  char out[8];\n  strcpy(out, in);\n}\n",
  "samples/lib.rt":
    "#[total]\nfn half(x: u32) -> u32\n  requires x < 100\n  ensures result <= x\n{ x / 2 }\n",
};
