/**
 * Built-in Z3 questions for `shipwright prove` (F1). Each one asks for an input on which the function
 * that production calls breaks its promise; `unsat` means that there is none. The functions come from
 * `verified-core.ts` through the generated SMT file, never from a copy written here (ADR-0046).
 */
import { VERIFIED_CORE_SMT } from "../../../shared/kernel/verified-core-smt.generated";

export type ObligationCategory = "fencing" | "budget" | "trust" | "spec" | "smt2";

export interface FormalObligation {
  readonly id: string;
  readonly name: string;
  readonly category: ObligationCategory;
  readonly description: string;
  readonly smtLib2: string;
}

type CoreName = keyof typeof VERIFIED_CORE_SMT;

function question(
  uses: readonly CoreName[],
  ints: string,
  bools: string,
  asserts: readonly string[],
): string {
  const declare = (names: string, type: string) =>
    names.split(" ").flatMap((n) => (n ? [`(declare-const ${n} ${type})`] : []));
  return [
    "(set-logic QF_LIA)",
    ...uses.map((name) => VERIFIED_CORE_SMT[name]),
    ...declare(ints, "Int"),
    ...declare(bools, "Bool"),
    ...asserts.map((a) => `(assert ${a})`),
    "(check-sat)",
    "(get-model)",
  ].join("\n");
}

export const BUILTIN_OBLIGATIONS: Record<string, FormalObligation> = {
  "durability-fencing": {
    id: "FENCE-001",
    name: "superseded-worker-cannot-write",
    category: "fencing",
    description:
      "No worker whose epoch is older than the row's current epoch passes the lease check, at any time.",
    smtLib2: question(["leaseIsLive"], "row_epoch fence_epoch expires_at now", "finished", [
      "(< fence_epoch row_epoch)",
      "(leaseIsLive finished row_epoch fence_epoch expires_at now)",
    ]),
  },
  "budget-cap": {
    id: "BUDGET-001",
    name: "admitted-run-stays-within-cap",
    category: "budget",
    description:
      "A run that the budget check admits, and that costs at most its estimate, cannot take spend past the cap.",
    smtLib2: question(["budgetAllows"], "spent estimate actual cap", "ledger_complete", [
      "(budgetAllows ledger_complete spent estimate cap)",
      "(<= actual estimate)",
      "(> (+ spent actual) cap)",
    ]),
  },
  "trust-tier": {
    id: "TRUST-001",
    name: "high-risk-or-untested-never-auto-merges",
    category: "trust",
    description:
      "No change with high-risk files, failed or missing tests, review, audit or receipt, or more than 150 counted lines is auto-merged.",
    smtLib2: question(
      ["autoMergeAllowed"],
      "high_risk lines files",
      "redteam_failed receipt tests audit app_failed blocked review mutation unsigned",
      [
        "(autoMergeAllowed high_risk lines files redteam_failed receipt tests audit app_failed blocked review mutation unsigned)",
        "(or (> high_risk 0) (> lines 150) (not tests) (not audit) (not review) (not receipt) redteam_failed)",
      ],
    ),
  },
  "breaker-monotonicity": {
    id: "BREAKER-001",
    name: "spent-budget-stays-closed",
    category: "budget",
    description:
      "Once spend reaches the cap, further spend never makes the budget check admit a run again that day.",
    smtLib2: question(["budgetAllows"], "spent more estimate cap", "ledger_complete", [
      "(>= spent cap)",
      "(>= more 0)",
      "(budgetAllows ledger_complete (+ spent more) estimate cap)",
    ]),
  },
  "f10-idempotency": {
    id: "F10-001",
    name: "side-effect-needs-the-current-lease",
    category: "fencing",
    description:
      "After a takeover, the previous holder's token cannot start or finish a side effect. (That one key runs once is a database constraint, tested but not proved here.)",
    smtLib2: question(["leaseIsLive", "nextEpoch"], "epoch expires_at now", "finished", [
      "(leaseIsLive finished (nextEpoch epoch) epoch expires_at now)",
    ]),
  },
  "pcc-kernel": {
    id: "PCC-001",
    name: "pcc-kernel-no-bypass",
    category: "trust",
    description:
      "The proof-carrying change kernel never allows a merge without a person when any of its 8 gates fails or a counterexample exists.",
    smtLib2: question(
      ["proofGate", "pccAllowsMerge"],
      "proved min_proved counterexamples vacuous",
      "g1 g3 g4 g5 g6 g7 g8",
      [
        "(pccAllowsMerge g1 (proofGate proved min_proved counterexamples vacuous) g3 g4 g5 g6 g7 g8)",
        "(or (not g1) (not g3) (not g4) (not g5) (not g6) (not g7) (not g8) (> counterexamples 0))",
      ],
    ),
  },
};
