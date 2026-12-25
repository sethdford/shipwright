/**
 * Shipwright v13.0 Pillar 4 (ADR-0038): F2 CLI handler for `shipwright eval probes`.
 *
 * Red-team hardened (M15): only runs demo De Bruijn fixtures under `--demo` and never inflates
 * `debruijnAstChecks` on unrelated `--files` runs.
 */

import { addCounts } from "../../../shared/kernel/counters";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import { compareDecisionSurfaceAst } from "../domain/debruijn-ast";
import { evaluateInvariantProbes } from "../domain/invariant-probes";

const DEMO_BEFORE = `export function allowRetry(retries: number, maxRetries: number): boolean {
  if (retries >= maxRetries) return false;
  return retries >= 0;
}`;

const DEMO_AFTER_BENIGN = `function withinCap(n: number, cap: number): boolean {
  return n >= cap;
}
// Benign refactor: renamed parameters + extracted pure local helper
export function allowRetry(attempts: number, limit: number): boolean {
  if (withinCap(attempts, limit)) return false;
  return attempts >= 0;
}`;

const DEMO_AFTER_MUTATED = `export function allowRetry(retries: number, maxRetries: number): boolean {
  if (retries > maxRetries) return false;
  return retries >= 0;
}`;

const DEMO_CLEAN_MODULE = `export function verifyFence(token: number, expected: number): boolean {
  if (token !== expected) throw new Error("stale fence");
  return true;
}`;

function runDemoAstCheck() {
  const benign = compareDecisionSurfaceAst(DEMO_BEFORE, DEMO_AFTER_BENIGN);
  const mutated = compareDecisionSurfaceAst(DEMO_BEFORE, DEMO_AFTER_MUTATED);
  return {
    benignRefactorEquiv: benign.alphaEquivalent,
    inlinedHelpers: benign.inlinedAfter,
    semanticMutationCaught: !mutated.alphaEquivalent,
    passed: benign.alphaEquivalent && !mutated.alphaEquivalent,
  };
}

export async function runEvalProbesCli(
  opts: { readonly files: readonly string[]; readonly demo: boolean; readonly json: boolean },
  io: { out(line: string): void; err(line: string): void },
  ws?: WorkspaceStore,
): Promise<number> {
  const loaded: Array<{ readonly path: string; readonly content: string }> = [];
  if (opts.demo) {
    loaded.push({ path: "demo/fence.ts", content: DEMO_CLEAN_MODULE });
  } else if (ws) {
    for (const f of opts.files) {
      const content = await ws.readText(f);
      if (content === null) {
        io.err(`✗ eval probes: cannot read ${f}`);
        return 1;
      }
      loaded.push({ path: f, content });
    }
  }
  const probes = evaluateInvariantProbes(loaded);
  const astResult = opts.demo ? runDemoAstCheck() : null;
  const passed = probes.passed && (astResult ? astResult.passed : true);
  await addCounts(ws, "v13", {
    debruijnAstChecks: astResult ? 2 : 0,
    invariantProbesPassed: probes.passed ? probes.probesRun : 0,
  });
  const payload = {
    schema: "eval-probes-1",
    passed,
    ...(astResult ? { debruijnAst: astResult } : {}),
    invariantProbes: probes,
  };
  io.out(
    opts.json
      ? JSON.stringify(payload, null, 2)
      : `eval probes [${wordFor(passed, "PASS", "FAIL")}]: probes=${probes.probesRun} (${probes.findings.length} finding(s))`,
  );
  return passed ? 0 : 2;
}
