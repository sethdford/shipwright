/**
 * Shipwright v18.0 Pillar 1 (ADR-0043): Pure F1 Unbounded k-Induction Engine &
 * Lean 4 (--trust=0) Inductive Safety Proof Exporter.
 *
 * Upgrades finite-horizon BMC (no bug in k steps) to mathematical proof over ALL
 * infinite execution lengths (∀ t ∈ ℕ):
 *  - Base case: init(s_0) ∧ T(s_0..s_{k-1}) ⇒ ∀ i < k, Inv(s_i)
 *  - Inductive step: ∀ s_0..s_k, T(s_0..s_k) ∧ (∀ i < k, Inv(s_i)) ⇒ Inv(s_k)
 *  - Lean 4 export: zero-sorry, zero-axiom structural induction theorem over List Action.
 */
import {
  type ProtocolSpec,
  type ProtocolTransition,
  validateProtocolSpec,
  validateSmtExpr,
} from "./protocol-bmc";

export interface KInductionQueries {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly protocol: string;
  readonly k: number;
  readonly nonVacuitySmt2: string;
  readonly baseSmt2: string;
  readonly stepSmt2: string;
}

function substStep(expr: string, varNames: readonly string[], step: number): string {
  let out = expr;
  for (const name of varNames) {
    out = out.replaceAll(`{{${name}}}`, `${name}_${step}`);
  }
  return out;
}

function conj(parts: readonly string[]): string {
  if (parts.length === 0) return "true";
  return parts.length === 1 ? (parts[0] ?? "true") : `(and ${parts.join(" ")})`;
}

function compileStepTransition(
  tr: ProtocolTransition,
  varNames: readonly string[],
  step: number,
): string {
  const parts: string[] = [substStep(tr.guardSmt, varNames, step)];
  for (const v of varNames) {
    const upd = tr.updates[v];
    parts.push(
      upd !== undefined
        ? `(= ${v}_${step + 1} ${substStep(upd, varNames, step)})`
        : `(= ${v}_${step + 1} ${v}_${step})`,
    );
  }
  return conj(parts);
}

function combinedInvariant(spec: ProtocolSpec, auxInvariantSmt?: string): string {
  return auxInvariantSmt?.trim()
    ? `(and ${spec.safetyInvariantSmt} ${auxInvariantSmt.trim()})`
    : spec.safetyInvariantSmt;
}

function declareAndLinkTransitions(spec: ProtocolSpec, maxStep: number): string[] {
  const varNames = spec.variables.map((v) => v.name);
  const lines: string[] = ["(set-logic QF_LIA)"];
  for (let t = 0; t <= maxStep; t++) {
    for (const v of varNames) lines.push(`(declare-const ${v}_${t} Int)`);
  }
  for (let t = 0; t < maxStep; t++) {
    const disj = spec.transitions.map((tr) => compileStepTransition(tr, varNames, t));
    const stutter = conj(varNames.map((v) => `(= ${v}_${t + 1} ${v}_${t})`));
    lines.push(`(assert (or ${disj.join(" ")} ${stutter}))`);
  }
  return lines;
}

function buildNonVacuityQuery(spec: ProtocolSpec, inv: string): string {
  const varNames = spec.variables.map((v) => v.name);
  const lines = ["(set-logic QF_LIA)"];
  for (const v of spec.variables) {
    const lit = v.initial < 0 ? `(- ${Math.abs(v.initial)})` : String(v.initial);
    lines.push(`(declare-const ${v.name}_0 Int)`, `(assert (= ${v.name}_0 ${lit}))`);
  }
  lines.push(`(assert ${substStep(inv, varNames, 0)})`, "(check-sat)");
  return `${lines.join("\n")}\n`;
}

function invalidKInduction(name: string, errors: readonly string[]): KInductionQueries {
  return {
    valid: false,
    errors,
    protocol: name,
    k: 0,
    nonVacuitySmt2: "",
    baseSmt2: "",
    stepSmt2: "",
  };
}

/** Compiles non-vacuity, base-case (0..k-1), and unbounded k-induction step (s_0..s_k) Z3 queries. */
export function compileKInductionQueries(
  spec: ProtocolSpec,
  auxInvariantSmt?: string,
  k = 2,
): KInductionQueries {
  const errors = [...validateProtocolSpec(spec)];
  if (auxInvariantSmt?.trim()) {
    validateSmtExpr(
      auxInvariantSmt,
      "auxInvariantSmt",
      new Set((spec?.variables ?? []).map((v) => v.name)),
      errors,
    );
  }
  if (errors.length > 0) return invalidKInduction(spec?.name ?? "invalid", errors);
  const bound = Math.max(1, Math.min(10, Math.trunc(k)));
  const varNames = spec.variables.map((v) => v.name);
  const inv = combinedInvariant(spec, auxInvariantSmt);
  const baseLines = declareAndLinkTransitions(spec, bound - 1);
  for (const v of spec.variables) {
    const lit = v.initial < 0 ? `(- ${Math.abs(v.initial)})` : String(v.initial);
    baseLines.push(`(assert (= ${v.name}_0 ${lit}))`);
  }
  const baseInvs = Array.from({ length: bound }, (_, t) => substStep(inv, varNames, t));
  baseLines.push(`(assert (not ${conj(baseInvs)}))`, "(check-sat)");
  const stepLines = declareAndLinkTransitions(spec, bound);
  for (let t = 0; t < bound; t++) stepLines.push(`(assert ${substStep(inv, varNames, t)})`);
  stepLines.push(`(assert (not ${substStep(inv, varNames, bound)}))`, "(check-sat)");
  return {
    valid: true,
    errors: [],
    protocol: spec.name,
    k: bound,
    nonVacuitySmt2: buildNonVacuityQuery(spec, inv),
    baseSmt2: `${baseLines.join("\n")}\n`,
    stepSmt2: `${stepLines.join("\n")}\n`,
  };
}

/** Auxiliary inductive strengthening invariant proving Shipwright's F10 lease safe ∀ t ∈ ℕ. */
export const SHIPWRIGHT_LEASE_AUX_INVARIANT = [
  "(and",
  "(>= {{lease_epoch}} 0)",
  "(>= {{a_epoch}} 0)",
  "(>= {{b_epoch}} 0)",
  "(<= {{a_epoch}} {{lease_epoch}})",
  "(<= {{b_epoch}} {{lease_epoch}})",
  "(>= {{writes_a}} 0)",
  "(>= {{writes_b}} 0)",
  "(= {{stale_writes}} 0)",
  "(or (= {{effect_done}} 0) (= {{effect_done}} 1))",
  "(=> (= {{effect_done}} 0) (= (+ {{writes_a}} {{writes_b}}) 0))",
  "(=> (= {{effect_done}} 1) (= (+ {{writes_a}} {{writes_b}}) 1))",
  ")",
].join(" ");

/** Auxiliary inductive strengthening invariant proving the distributed saga safe ∀ t ∈ ℕ. */
export const DISTRIBUTED_SAGA_AUX_INVARIANT = [
  "(and",
  "(or (= {{paid}} 0) (= {{paid}} 1))",
  "(or (= {{reserved}} 0) (= {{reserved}} 1))",
  "(or (= {{committed}} 0) (= {{committed}} 1))",
  "(or (= {{compensated}} 0) (= {{compensated}} 1))",
  "(=> (= {{reserved}} 1) (and (= {{paid}} 1) (= {{compensated}} 0)))",
  "(=> (= {{compensated}} 1) (and (= {{paid}} 0) (= {{reserved}} 0) (= {{committed}} 0)))",
  ")",
].join(" ");

const LEAN4_LEASE_THEOREM_LINES: readonly string[] = [
  "-- Shipwright v18.1 (ADR-0043): Machine-checked unbounded inductive safety proof (--trust=0)",
  "-- Proves zero split-brain dual-writes AND zero stale-epoch writes across ALL List LeaseAction.",
  "namespace ShipwrightLeaseInduction",
  "",
  "structure LeaseState where",
  "  leaseEpoch : Nat",
  "  aEpoch : Nat",
  "  bEpoch : Nat",
  "  effectDone : Bool",
  "  writesA : Nat",
  "  writesB : Nat",
  "  staleWrites : Nat",
  "deriving Repr",
  "",
  "inductive LeaseAction where",
  "  | claimA | claimB | writeA | writeB | stutter",
  "",
  "def initState : LeaseState :=",
  "  { leaseEpoch := 0, aEpoch := 0, bEpoch := 0, effectDone := false, writesA := 0, writesB := 0, staleWrites := 0 }",
  "",
  "def step (s : LeaseState) (a : LeaseAction) : LeaseState :=",
  "  match a with",
  "  | .claimA => { s with leaseEpoch := s.leaseEpoch + 1, aEpoch := s.leaseEpoch + 1 }",
  "  | .claimB => { s with leaseEpoch := s.leaseEpoch + 1, bEpoch := s.leaseEpoch + 1 }",
  "  | .writeA =>",
  "      if s.aEpoch > 0 && s.aEpoch == s.leaseEpoch && !s.effectDone then",
  "        { s with effectDone := true, writesA := s.writesA + 1,",
  "                 staleWrites := if s.aEpoch == s.leaseEpoch then s.staleWrites else s.staleWrites + 1 }",
  "      else s",
  "  | .writeB =>",
  "      if s.bEpoch > 0 && s.bEpoch == s.leaseEpoch && !s.effectDone then",
  "        { s with effectDone := true, writesB := s.writesB + 1,",
  "                 staleWrites := if s.bEpoch == s.leaseEpoch then s.staleWrites else s.staleWrites + 1 }",
  "      else s",
  "  | .stutter => s",
  "",
  "def inv (s : LeaseState) : Prop :=",
  "  s.staleWrites = 0 ∧",
  "  (s.effectDone = false → s.writesA + s.writesB = 0) ∧",
  "  (s.effectDone = true → s.writesA + s.writesB = 1)",
  "",
  "def exec (s : LeaseState) : List LeaseAction → LeaseState",
  "  | [] => s",
  "  | a :: rest => exec (step s a) rest",
  "",
  "theorem stale_write_a_blocked (s : LeaseState) (h : s.aEpoch ≠ s.leaseEpoch) : step s .writeA = s := by",
  "  unfold step; simp [h]",
  "",
  "theorem stale_write_b_blocked (s : LeaseState) (h : s.bEpoch ≠ s.leaseEpoch) : step s .writeB = s := by",
  "  unfold step; simp [h]",
  "",
  "theorem init_inv : inv initState := by",
  "  refine ⟨rfl, ?_, ?_⟩ <;> intro h <;> simp [initState] at h ⊢",
  "",
  "theorem step_inv (s : LeaseState) (a : LeaseAction) (h : inv s) : inv (step s a) := by",
  "  rcases h with ⟨hStale, hZero, hOne⟩",
  "  cases a with",
  "  | claimA => exact ⟨hStale, hZero, hOne⟩",
  "  | claimB => exact ⟨hStale, hZero, hOne⟩",
  "  | stutter => exact ⟨hStale, hZero, hOne⟩",
  "  | writeA =>",
  "    unfold step; dsimp; split",
  "    · rename_i hc",
  "      have hEq : s.aEpoch = s.leaseEpoch := by simp_all",
  "      have hfd : s.effectDone = false := by simp_all",
  "      have hz : s.writesA + s.writesB = 0 := hZero hfd",
  "      refine ⟨?_, ?_, ?_⟩",
  "      · simp [hEq, hStale]",
  "      · intro hf; simp at hf",
  "      · intro _; simp; omega",
  "    · exact ⟨hStale, hZero, hOne⟩",
  "  | writeB =>",
  "    unfold step; dsimp; split",
  "    · rename_i hc",
  "      have hEq : s.bEpoch = s.leaseEpoch := by simp_all",
  "      have hfd : s.effectDone = false := by simp_all",
  "      have hz : s.writesA + s.writesB = 0 := hZero hfd",
  "      refine ⟨?_, ?_, ?_⟩",
  "      · simp [hEq, hStale]",
  "      · intro hf; simp at hf",
  "      · intro _; simp; omega",
  "    · exact ⟨hStale, hZero, hOne⟩",
  "",
  "theorem exec_inv (actions : List LeaseAction) (s : LeaseState) (h : inv s) : inv (exec s actions) := by",
  "  induction actions generalizing s with",
  "  | nil => exact h",
  "  | cons a rest ih => exact ih (step s a) (step_inv s a h)",
  "",
  "theorem unbounded_no_split_brain (actions : List LeaseAction) :",
  "    let final := exec initState actions",
  "    final.writesA + final.writesB ≤ 1 ∧ final.staleWrites = 0 := by",
  "  have h := exec_inv actions initState init_inv",
  "  rcases h with ⟨hStale, hZero, hOne⟩",
  "  refine ⟨?_, hStale⟩",
  "  cases hd : (exec initState actions).effectDone with",
  "  | false => have := hZero hd; omega",
  "  | true => have := hOne hd; omega",
  "",
  "end ShipwrightLeaseInduction",
  "",
];

/** Emits a zero-sorry, zero-axiom Lean 4 theorem proving F10 lease split-brain & stale-write impossibility ∀ traces. */
export function emitLean4LeaseInductiveTheorem(): string {
  return LEAN4_LEASE_THEOREM_LINES.join("\n");
}
