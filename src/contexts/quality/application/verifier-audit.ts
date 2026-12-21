/**
 * F2 Application Handler for `shipwright eval audit` (v11.0 Pillar 1: CVDP-Verified).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  auditTestSuiteSource,
  type TestFileSource,
  type VerifierAuditReport,
} from "../domain/verifier-audit";

export interface EvalAuditOptions {
  readonly files: readonly string[];
  readonly demo?: boolean;
}

const DEMO_TEST_FILES: readonly TestFileSource[] = [
  {
    path: "demo/sound.test.ts",
    content: `test("verifies positive & error paths", () => { expect(add(1, 2)).toBe(3); expect(() => add(NaN, 1)).toThrow(); });`,
  },
  {
    path: "demo/leaky-verifier.test.ts",
    content: `test("vacuous harness", () => { expect(true).toBe(true); try { run(); } catch {} });\ntest.skip("unrun", () => {});`,
  },
];

/** Reads target test files through WorkspaceStore and runs the pure CVDP verifier soundness audit. */
export async function runVerifierAudit(
  ws: WorkspaceStore,
  opts: EvalAuditOptions,
): Promise<Result<VerifierAuditReport, string>> {
  if (opts.demo) {
    return ok(auditTestSuiteSource(DEMO_TEST_FILES));
  }
  if (opts.files.length === 0) {
    return err("provide --files FILE1,FILE2 or --demo");
  }
  const loaded: TestFileSource[] = [];
  for (const path of opts.files) {
    const content = await ws.readText(path);
    if (content === null) return err(`cannot read test file: ${path}`);
    loaded.push({ path, content });
  }
  return ok(auditTestSuiteSource(loaded));
}
