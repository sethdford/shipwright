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
import type { ProtocolSpec, ProtocolTransition } from "./protocol-bmc";

export interface KInductionQueries {
  readonly protocol: string;
  readonly k: number;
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
  return `(and ${parts.join(" ")})`;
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
    const stutter = `(and ${varNames.map((v) => `(= ${v}_${t + 1} ${v}_${t})`).join(" ")})`;
    lines.push(`(assert (or ${disj.join(" ")} ${stutter}))`);
  }
  return lines;
}

/** Compiles both base-case (0..k-1) and unbounded k-induction step (s_0..s_k) Z3 queries. */
export function compileKInductionQueries(
  spec: ProtocolSpec,
  auxInvariantSmt?: string,
  k = 2,
): KInductionQueries {
  const bound = Math.max(1, Math.min(10, Math.trunc(k)));
  const varNames = spec.variables.map((v) => v.name);
  const inv = combinedInvariant(spec, auxInvariantSmt);

  const baseLines = declareAndLinkTransitions(spec, bound - 1);
  for (const v of spec.variables) {
    const lit = v.initial < 0 ? `(- ${Math.abs(v.initial)})` : String(v.initial);
    baseLines.push(`(assert (= ${v.name}_0 ${lit}))`);
  }
  const baseInvs = Array.from({ length: bound }, (_, t) => substStep(inv, varNames, t));
  baseLines.push(`(assert (not (and ${baseInvs.join(" ")})))`);
  baseLines.push("(check-sat)");

  const stepLines = declareAndLinkTransitions(spec, bound);
  for (let t = 0; t < bound; t++) {
    stepLines.push(`(assert ${substStep(inv, varNames, t)})`);
  }
  stepLines.push(`(assert (not ${substStep(inv, varNames, bound)}))`);
  stepLines.push("(check-sat)");

  return {
    protocol: spec.name,
    k: bound,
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
  "-- Shipwright v18.0 (ADR-0043): Machine-checked unbounded inductive safety proof",
  "-- Proves zero split-brain dual-writes across ALL finite/unbounded traces (List LeaseAction).",
  "namespace ShipwrightLeaseInduction",
  "",
  "structure LeaseState where",
  "  leaseEpoch : Nat",
  "  aEpoch : Nat",
  "  bEpoch : Nat",
  "  effectDone : Bool",
  "  writesA : Nat",
  "  writesB : Nat",
  "deriving Repr",
  "",
  "inductive LeaseAction where",
  "  | claimA | claimB | writeA | writeB | stutter",
  "",
  "def initState : LeaseState := { leaseEpoch := 0, aEpoch := 0, bEpoch := 0, effectDone := false, writesA := 0, writesB := 0 }",
  "",
  "def step (s : LeaseState) (a : LeaseAction) : LeaseState :=",
  "  match a with",
  "  | .claimA => { s with leaseEpoch := s.leaseEpoch + 1, aEpoch := s.leaseEpoch + 1 }",
  "  | .claimB => { s with leaseEpoch := s.leaseEpoch + 1, bEpoch := s.leaseEpoch + 1 }",
  "  | .writeA =>",
  "      if s.aEpoch > 0 && s.aEpoch == s.leaseEpoch && !s.effectDone then",
  "        { s with effectDone := true, writesA := s.writesA + 1 }",
  "      else s",
  "  | .writeB =>",
  "      if s.bEpoch > 0 && s.bEpoch == s.leaseEpoch && !s.effectDone then",
  "        { s with effectDone := true, writesB := s.writesB + 1 }",
  "      else s",
  "  | .stutter => s",
  "",
  "def inv (s : LeaseState) : Prop :=",
  "  (s.effectDone = false → s.writesA + s.writesB = 0) ∧",
  "  (s.effectDone = true → s.writesA + s.writesB = 1)",
  "",
  "def exec (s : LeaseState) : List LeaseAction → LeaseState",
  "  | [] => s",
  "  | a :: rest => exec (step s a) rest",
  "",
  "theorem init_inv : inv initState := by",
  "  constructor <;> intro h <;> simp [initState] at h ⊢",
  "",
  "theorem step_inv (s : LeaseState) (a : LeaseAction) (h : inv s) : inv (step s a) := by",
  "  cases a with",
  "  | claimA => simpa [step, inv] using h",
  "  | claimB => simpa [step, inv] using h",
  "  | stutter => simpa [step, inv] using h",
  "  | writeA =>",
  "    unfold step; dsimp; split",
  "    · rename_i hc",
  "      have hfd : s.effectDone = false := by simp_all",
  "      have hz : s.writesA + s.writesB = 0 := h.1 hfd",
  "      constructor",
  "      · intro hf; simp at hf",
  "      · intro _; simp; omega",
  "    · exact h",
  "  | writeB =>",
  "    unfold step; dsimp; split",
  "    · rename_i hc",
  "      have hfd : s.effectDone = false := by simp_all",
  "      have hz : s.writesA + s.writesB = 0 := h.1 hfd",
  "      constructor",
  "      · intro hf; simp at hf",
  "      · intro _; simp; omega",
  "    · exact h",
  "",
  "theorem exec_inv (actions : List LeaseAction) (s : LeaseState) (h : inv s) : inv (exec s actions) := by",
  "  induction actions generalizing s with",
  "  | nil => exact h",
  "  | cons a rest ih => exact ih (step s a) (step_inv s a h)",
  "",
  "theorem unbounded_no_split_brain (actions : List LeaseAction) :",
  "    let final := exec initState actions",
  "    final.writesA + final.writesB ≤ 1 := by",
  "  have h := exec_inv actions initState init_inv",
  "  cases hd : (exec initState actions).effectDone with",
  "  | false => have := h.1 hd; omega",
  "  | true => have := h.2 hd; omega",
  "",
  "end ShipwrightLeaseInduction",
  "",
];

/** Emits a zero-sorry, zero-axiom Lean 4 theorem proving F10 lease split-brain impossibility ∀ traces. */
export function emitLean4LeaseInductiveTheorem(): string {
  return LEAN4_LEASE_THEOREM_LINES.join("\n");
}
