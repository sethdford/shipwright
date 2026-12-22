/**
 * Pillar 2 (v7.0): SatisFix Anti-Satisficing Requirement Traceability Gate (F1 pure domain).
 * Inspired by Purdue's arXiv:2611.16289 ("Specification Satisficing in AI Coding Agents"):
 * enforces 100% requirement-to-proof traceability (`REQ-NNN` -> binding proof/test/trace)
 * and rejects diffs exhibiting silent requirement abandonment or assertion weakening.
 */

export type EvidenceKind =
  "z3_proof" | "locked_test" | "shadow_trace" | "mutation_kill" | "twin_assert";

export interface RequirementBinding {
  readonly reqId: string;
  readonly kind: EvidenceKind;
  readonly artifact: string;
  readonly passed: boolean;
}

export interface SatisficingSignal {
  readonly rule: string;
  readonly line: number;
  readonly snippet: string;
}

export interface SatisfixReport {
  readonly schema: 1;
  readonly passed: boolean;
  readonly verdict: "COMPLETE" | "SATISFICING_DETECTED" | "INCOMPLETE";
  readonly totalRequirements: number;
  readonly boundRequirements: number;
  readonly coveragePct: number;
  readonly unboundReqIds: readonly string[];
  readonly failedReqIds: readonly string[];
  readonly satisficingSignals: readonly SatisficingSignal[];
}

const SATISFICING_RULES: ReadonlyArray<{ readonly rule: string; readonly re: RegExp }> = [
  { rule: "skipped_test", re: /\b(?:it|test|describe)\.skip\s*\(|\bx(?:it|test|describe)\s*\(/ },
  {
    rule: "tautological_assert",
    re: /expect\s*\(\s*(?:true|1|"ok")\s*\)\s*\.toBe\s*\(\s*(?:true|1|"ok")\s*\)/,
  },
  { rule: "placeholder_stub", re: /\/\/\s*(?:TODO|FIXME|HACK|STUB|SIMPLIFIED|PLACEHOLDER)\b/i },
  { rule: "deferred_throw", re: /throw\s+new\s+Error\s*\(\s*["'](?:not implemented|todo|stub)/i },
  { rule: "suppressed_check", re: /@ts-ignore|@ts-nocheck|biome-ignore/ },
];

import { analyzeProofGlassTaint } from "./proofglass-taint";

/** Scans added diff lines (`+...`) or raw code for direct & multi-hop ProofGlass shortcuts. */
/** The lines that count, with their numbers: of a diff only the added ones. */
function linesToScan(diffOrSource: string): readonly { line: number; text: string }[] {
  const lines = diffOrSource.split(/\r?\n/).map((text, index) => ({ line: index + 1, text }));
  const isDiff = lines.some(({ text }) => text.startsWith("+++ ") || text.startsWith("@@ "));
  if (!isDiff) return lines;
  return lines
    .filter(({ text }) => text.startsWith("+") && !text.startsWith("+++"))
    .map(({ line, text }) => ({ line, text: text.slice(1) }));
}

export function scanSatisficingSignals(diffOrSource: string): readonly SatisficingSignal[] {
  const found = linesToScan(diffOrSource).flatMap(({ line, text }) =>
    SATISFICING_RULES.filter(({ re }) => re.test(text)).map(({ rule }) => ({
      rule,
      line,
      snippet: text.trim().slice(0, 100),
    })),
  );
  const tainted = analyzeProofGlassTaint(diffOrSource).chains.map(({ rule, line, snippet }) => ({
    rule,
    line,
    snippet,
  }));
  // The first signal of a rule on a line counts.
  const signals = new Map<string, SatisficingSignal>();
  for (const signal of [...found, ...tainted]) {
    const key = `${signal.line}:${signal.rule}`;
    if (!signals.has(key)) signals.set(key, signal);
  }
  return [...signals.values()];
}

function tallyRequirementBindings(
  uniqueReqs: readonly string[],
  bindings: readonly RequirementBinding[],
) {
  const byReq = new Map<string, RequirementBinding[]>();
  for (const b of bindings) {
    const list = byReq.get(b.reqId) ?? [];
    list.push(b);
    byReq.set(b.reqId, list);
  }
  const unboundReqIds: string[] = [];
  const failedReqIds: string[] = [];
  let boundRequirements = 0;
  for (const id of uniqueReqs) {
    const matches = byReq.get(id) ?? [];
    if (matches.length === 0) unboundReqIds.push(id);
    else if (matches.some((m) => m.passed)) boundRequirements++;
    else failedReqIds.push(id);
  }
  return { unboundReqIds, failedReqIds, boundRequirements };
}

function verdictFor(satisficingSignals: readonly SatisficingSignal[], incomplete: boolean) {
  if (satisficingSignals.length > 0) return "SATISFICING_DETECTED";
  if (incomplete) return "INCOMPLETE";
  return "COMPLETE";
}

/** Verifies 100% REQ-NNN coverage and zero satisficing signals fail-closed. */
export function evaluateSatisfix(
  requiredIds: readonly string[],
  bindings: readonly RequirementBinding[],
  diffOrSource = "",
): SatisfixReport {
  const uniqueReqs = [...new Set(requiredIds.filter((id) => id.trim().length > 0))];
  const { unboundReqIds, failedReqIds, boundRequirements } = tallyRequirementBindings(
    uniqueReqs,
    bindings,
  );
  const satisficingSignals = diffOrSource ? scanSatisficingSignals(diffOrSource) : [];
  const totalRequirements = uniqueReqs.length;
  const coveragePct =
    totalRequirements === 0 ? 100 : Math.round((boundRequirements / totalRequirements) * 100);
  const incomplete = totalRequirements === 0 || unboundReqIds.length > 0 || failedReqIds.length > 0;
  const verdict = verdictFor(satisficingSignals, incomplete);
  return {
    schema: 1,
    passed: verdict === "COMPLETE",
    verdict,
    totalRequirements,
    boundRequirements,
    coveragePct,
    unboundReqIds,
    failedReqIds,
    satisficingSignals,
  };
}
