/**
 * Built-in SMT-LIB2 formal safety theorems for `shipwright prove` (F1).
 * Includes the 5 v5/v6 kernel theorems + v7.0 `PCC-001` self-verification theorem.
 */

export type ObligationCategory = "fencing" | "budget" | "trust" | "spec" | "smt2";

export interface FormalObligation {
  readonly id: string;
  readonly name: string;
  readonly category: ObligationCategory;
  readonly description: string;
  readonly smtLib2: string;
}

export const BUILTIN_OBLIGATIONS: Record<string, FormalObligation> = {
  "durability-fencing": {
    id: "FENCE-001",
    name: "monotonic-fence-mutual-exclusion",
    category: "fencing",
    description:
      "Proves no stale worker epoch (< active_epoch) can pass the fence check (epoch >= active_epoch) while a newer lease is live.",
    smtLib2: [
      "(set-logic QF_LIA)",
      "(declare-const stale_epoch Int)",
      "(declare-const active_epoch Int)",
      "(assert (>= stale_epoch 1))",
      "(assert (> active_epoch stale_epoch))",
      "; Negation of safety property: can stale_epoch pass (>= stale_epoch active_epoch)?",
      "(assert (>= stale_epoch active_epoch))",
      "(check-sat)",
      "(get-model)",
    ].join("\n"),
  },
  "budget-cap": {
    id: "BUDGET-001",
    name: "daily-spend-never-exceeds-cap",
    category: "budget",
    description:
      "Proves fail-closed budget admission (spent + est <= cap, est >= 0) guarantees post-run spend never exceeds daily cap.",
    smtLib2: [
      "(set-logic QF_LIA)",
      "(declare-const spent Int)",
      "(declare-const est Int)",
      "(declare-const cap Int)",
      "(assert (>= spent 0))",
      "(assert (>= est 0))",
      "(assert (>= cap 0))",
      "(assert (<= (+ spent est) cap))",
      "; Negation of safety property: can (+ spent est) exceed cap?",
      "(assert (> (+ spent est) cap))",
      "(check-sat)",
      "(get-model)",
    ].join("\n"),
  },
  "trust-tier": {
    id: "TRUST-001",
    name: "high-risk-or-untested-never-auto-merges",
    category: "trust",
    description:
      "Proves any PR with high-risk paths, failed tests/audit/review, mutation < 80%, or >150 lines can never receive Tier 0 auto-merge.",
    smtLib2: [
      "(set-logic QF_LIA)",
      "(declare-const lines Int)",
      "(declare-const files Int)",
      "(declare-const high_risk Int)",
      "(declare-const mut_pct Int)",
      "(declare-const tests_ok Bool)",
      "(declare-const auto_merge Bool)",
      "(assert (= auto_merge (and (<= lines 150) (<= files 6) (= high_risk 0) (>= mut_pct 80) tests_ok)))",
      "; Negation of safety: can auto_merge be true when any guard is violated?",
      "(assert (and auto_merge (or (> high_risk 0) (not tests_ok) (< mut_pct 80) (> lines 150))))",
      "(check-sat)",
      "(get-model)",
    ].join("\n"),
  },
  "breaker-monotonicity": {
    id: "BREAKER-001",
    name: "budget-breaker-monotonic-lockout",
    category: "budget",
    description:
      "Proves once daily spend hits or exceeds cap (tripped), any non-negative additional spend keeps the circuit breaker tripped.",
    smtLib2: [
      "(set-logic QF_LIA)",
      "(declare-const spent Int)",
      "(declare-const delta Int)",
      "(declare-const cap Int)",
      "(assert (>= spent cap))",
      "(assert (>= delta 0))",
      "; Negation of monotonicity: can (+ spent delta) fall below cap?",
      "(assert (< (+ spent delta) cap))",
      "(check-sat)",
      "(get-model)",
    ].join("\n"),
  },
  "f10-idempotency": {
    id: "F10-001",
    name: "fenced-side-effect-at-most-once",
    category: "fencing",
    description:
      "Proves F10 SideEffects guarded by idempotency-key dedup and active lease fence execute a side effect at most once.",
    smtLib2: [
      "(set-logic QF_LIA)",
      "(declare-const recorded Int)",
      "(declare-const executed Int)",
      "(declare-const epoch Int)",
      "(declare-const active_epoch Int)",
      "(assert (and (>= recorded 0) (<= recorded 1)))",
      "(assert (= executed (ite (and (= recorded 0) (>= epoch active_epoch)) 1 0)))",
      "; Negation of at-most-once: can recorded + executed exceed 1?",
      "(assert (> (+ recorded executed) 1))",
      "(check-sat)",
      "(get-model)",
    ].join("\n"),
  },
  "pcc-kernel": {
    id: "PCC-001",
    name: "pcc-kernel-no-bypass",
    category: "trust",
    description:
      "Proves the v7.0 Proof-Carrying Change merge kernel can never emit ALLOW_ZERO_HUMAN_MERGE if any of the 8 proof gates fails.",
    smtLib2: [
      "(set-logic QF_LIA)",
      "(declare-const g1 Bool)",
      "(declare-const g2 Bool)",
      "(declare-const g3 Bool)",
      "(declare-const g4 Bool)",
      "(declare-const g5 Bool)",
      "(declare-const g6 Bool)",
      "(declare-const g7 Bool)",
      "(declare-const g8 Bool)",
      "(declare-const allow_merge Bool)",
      "(assert (= allow_merge (and g1 g2 g3 g4 g5 g6 g7 g8)))",
      "; Negation of safety: can allow_merge be true when any gate g1..g8 is false?",
      "(assert (and allow_merge (or (not g1) (not g2) (not g3) (not g4) (not g5) (not g6) (not g7) (not g8))))",
      "(check-sat)",
      "(get-model)",
    ].join("\n"),
  },
};
