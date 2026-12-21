/**
 * Shipwright v13.0 Pillar 5 (ADR-0038): AutoSpec-Fix Deterministic Counterexample Witness Synthesis
 * & Kernel-Checked Contract Repair (F1 pure domain).
 *
 * Ported from `sethdford/ai-research` v39.1.0 `autospec-fix`:
 * Converts failing `#probe` verdicts (`VACUOUS` / `TRIVIAL` / `REFUTED`), `SatisficingChallengeReport`
 * violations, `ClaimGateVerdict` (`B1–B8`) findings, and VIR boundary constraints into:
 *  1. Concrete failing counterexample witnesses (`WitnessCase`),
 *  2. Minimal deterministic contract repair patches (`ContractRepairPatch`), and
 *  3. Ready-to-inject CEGAR directives for Shipwright's autonomous build loop.
 */
import type { ClaimGateVerdict } from "./claim-gate-b1-b8";
import type { SatisficingChallengeReport, SatisficingFinding } from "./spec-satisficing";
import type { StatementProbeReport } from "./statement-probe";
import type { VirConstraint, VirDocument } from "./verification-ir";

export interface WitnessCase {
  readonly id: string;
  readonly source: "statement_probe" | "satisficing" | "claim_gate" | "vir_boundary";
  readonly failingInput: string;
  readonly expectedBehavior: string;
  readonly violatedContract: string;
}

export interface ContractRepairPatch {
  readonly id: string;
  readonly target: "spec" | "implementation" | "registry";
  readonly action: string;
  readonly rationale: string;
  readonly snippet: string;
}

export interface AutoSpecRepairPlan {
  readonly schema: "autospec-fix-1";
  readonly needsRepair: boolean;
  readonly witnesses: readonly WitnessCase[];
  readonly repairs: readonly ContractRepairPatch[];
  readonly cegarBullets: readonly string[];
}

function boundaryViolationValue(c: VirConstraint): number {
  if (c.op === ">=" || c.op === "=") return c.bound - 1;
  if (c.op === "<=") return c.bound + 1;
  if (c.op === ">") return c.bound;
  if (c.op === "<") return c.bound;
  return c.bound;
}

const PROBE_REPAIR_TEMPLATES: Record<
  "VACUOUS" | "TRIVIAL" | "REFUTED" | "EMPTY_CONTRACT" | "NOT_RUN",
  {
    readonly failingInput: string;
    readonly expected: string;
    readonly contract: string;
    readonly action: string;
    readonly snippet: string;
  }
> = {
  VACUOUS: {
    failingInput: "No valuation satisfies preconditions (antecedent=unsat)",
    expected: "At least one reachable input state must satisfy all preconditions",
    contract: "Non-vacuity invariant (P is satisfiable)",
    action: "Relax contradicting precondition bounds so feasible domain is non-empty",
    snippet:
      "# Replace conflicting preconditions with a feasible interval, e.g. retries >= 0 and retries <= 5",
  },
  TRIVIAL: {
    failingInput: "Every precondition-valid state already satisfies goal (P ∧ ¬G = unsat)",
    expected: "Postcondition must constrain implementation beyond preconditions",
    contract: "Non-triviality invariant (P ∧ ¬G is satisfiable)",
    action: "Tighten postcondition/invariant so a buggy implementation can falsify it",
    snippet: "Postcondition: retries <= 3  # strictly tighter than precondition upper bound",
  },
  REFUTED: {
    failingInput: "Preconditions and goal are jointly unsatisfiable (P ∧ G = unsat)",
    expected: "At least one state must satisfy P ∧ G",
    contract: "Joint satisfiability invariant",
    action: "Align goal range with precondition domain before code generation",
    snippet: "# Ensure goal bound intersects precondition interval (P ∧ G is sat)",
  },
  EMPTY_CONTRACT: {
    failingInput: "Specification contains zero postconditions or invariants",
    expected: "Declare at least one falsifiable Postcondition or Invariant",
    contract: "Non-empty formal contract requirement",
    action: "Add explicit falsifiable Postcondition/Invariant lines to the specification",
    snippet: "Postcondition: retries <= 3",
  },
  NOT_RUN: {
    failingInput: "Z3 verification layer did not complete (NOT_RUN — B6 fail-closed)",
    expected: "Z3 must execute cleanly with exit 0 and return sat/unsat",
    contract: "B6 mandatory verifier execution",
    action: "Restore Z3 solver availability and ensure spec integer bounds are safe integers",
    snippet: "# Verify `z3 --version` succeeds and spec bounds stay within Number.MAX_SAFE_INTEGER",
  },
};

function synthesizeProbeRepairs(
  probe: StatementProbeReport | undefined,
  witnesses: WitnessCase[],
  repairs: ContractRepairPatch[],
): void {
  if (!probe || probe.sound || probe.verdict === "NON_TRIVIAL") return;
  const tpl = PROBE_REPAIR_TEMPLATES[probe.verdict];
  witnesses.push({
    id: `W-PROBE-${probe.verdict}`,
    source: "statement_probe",
    failingInput: tpl.failingInput,
    expectedBehavior: tpl.expected,
    violatedContract: tpl.contract,
  });
  repairs.push({
    id: `R-PROBE-${probe.verdict}`,
    target: "spec",
    action: tpl.action,
    rationale: probe.reason,
    snippet: tpl.snippet,
  });
}

function repairForSatisficing(
  f: SatisficingFinding,
  idx: number,
): {
  readonly witness: WitnessCase;
  readonly repair: ContractRepairPatch;
} {
  const snippetMap: Record<SatisficingFinding["kind"], string> = {
    idempotency:
      "if (seenKeys.has(idempotencyKey)) return cachedResult; seenKeys.add(idempotencyKey);",
    partial_failure_rollback:
      "try { await applyStep(); } catch (err) { await rollbackStep(); throw err; }",
    concurrency_race: "if (record.fenceToken !== expectedFenceToken) throw new StaleFenceError();",
    boundary_empty_overflow:
      "if (!Number.isFinite(limit) || limit < 0 || limit > MAX_LIMIT) throw new RangeError();",
    unicode_encoding: "const normalized = decodeURIComponent(raw).normalize('NFC');",
    error_contract: "if (!res.ok) return { ok: false, error: res.error };",
    backwards_compat: "const version = payload.schemaVersion ?? 1;",
    example_overfitting:
      "// Replace hardcoded example branches with general predicate over all domain inputs",
  };
  return {
    witness: {
      id: `W-SAT-${idx + 1}`,
      source: "satisficing",
      failingInput: f.counterfactualChallenge,
      expectedBehavior: `Satisfy implicit obligation '${f.kind}' across unseen inputs`,
      violatedContract: f.message,
    },
    repair: {
      id: `R-SAT-${idx + 1}`,
      target: "implementation",
      action: `Add general '${f.kind}' guard and remove shortcut logic`,
      rationale: f.message,
      snippet: snippetMap[f.kind],
    },
  };
}

function synthesizeClaimAndVirRepairs(
  claimGate: ClaimGateVerdict | undefined,
  vir: VirDocument | undefined,
  witnesses: WitnessCase[],
  repairs: ContractRepairPatch[],
): void {
  if (claimGate && !claimGate.passed) {
    for (const [i, v] of claimGate.violations.entries()) {
      witnesses.push({
        id: `W-GATE-${v.code}-${i + 1}`,
        source: "claim_gate",
        failingInput: v.detail,
        expectedBehavior: `Comply with Claim Gate rule ${v.code}`,
        violatedContract: `Claim Gate ${v.code}`,
      });
      repairs.push({
        id: `R-GATE-${v.code}-${i + 1}`,
        target: "registry",
        action: `Eliminate ${v.code} violation (never admit sorryAx/trustCompiler or remap locked closure)`,
        rationale: v.detail,
        snippet: `// Enforce ${v.code}: lock full import closure & require PASS from every verification layer`,
      });
    }
  }
  if (vir && witnesses.length > 0) {
    for (const c of vir.constraints.slice(0, 3)) {
      const badVal = boundaryViolationValue(c);
      witnesses.push({
        id: `W-VIR-${c.id}`,
        source: "vir_boundary",
        failingInput: `${c.variable} = ${badVal}`,
        expectedBehavior: `Reject ${c.variable} = ${badVal} (${c.variable} ${c.op} ${c.bound})`,
        violatedContract: `${c.id}: ${c.variable} ${c.op} ${c.bound}`,
      });
    }
  }
}

/** Synthesizes deterministic counterexample witnesses, repair patches, and CEGAR bullets. */
export function synthesizeAutoSpecRepair(input: {
  readonly probe?: StatementProbeReport;
  readonly satisficing?: SatisficingChallengeReport;
  readonly claimGate?: ClaimGateVerdict;
  readonly vir?: VirDocument;
}): AutoSpecRepairPlan {
  const witnesses: WitnessCase[] = [];
  const repairs: ContractRepairPatch[] = [];
  synthesizeProbeRepairs(input.probe, witnesses, repairs);
  if (input.satisficing && input.satisficing.verdict !== "SOUND_CONTRACT") {
    for (const [i, f] of input.satisficing.findings.entries()) {
      const built = repairForSatisficing(f, i);
      witnesses.push(built.witness);
      repairs.push(built.repair);
    }
  }
  synthesizeClaimAndVirRepairs(input.claimGate, input.vir, witnesses, repairs);
  const cegarBullets = witnesses.map(
    (w, idx) =>
      `[${w.id}] Input \`${w.failingInput}\` violates ${w.violatedContract} -> ${repairs[idx]?.action ?? w.expectedBehavior}`,
  );
  return {
    schema: "autospec-fix-1",
    needsRepair: witnesses.length > 0 || repairs.length > 0,
    witnesses,
    repairs,
    cegarBullets,
  };
}
