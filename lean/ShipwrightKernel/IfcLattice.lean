/-!
Shipwright v14.0 Pillar 2 (ADR-0039): Machine-Checked Lean 4 Formalization of
Purpose-Compiled Information-Flow Control (IFC) Lattice & Non-Interference.
Zero `sorry`, zero extra axioms. This is a model written by hand. For theorems about the production
rule `flowAllowed`, see `CoreTheorems.lean` (ADR-0046).
-/

namespace ShipwrightKernel.IfcLattice

inductive SecLabel where
  | pub
  | internal
  | secret
  | topSecret
  deriving DecidableEq, Repr

def rank : SecLabel → Nat
  | .pub => 0
  | .internal => 1
  | .secret => 2
  | .topSecret => 3

/-- Information flow relation `a ⊑ b`. -/
def flowsTo (a b : SecLabel) : Bool :=
  decide (rank a ≤ rank b)

/-- Theorem 1: Reflexivity of the IFC lattice. -/
theorem flowsTo_refl (l : SecLabel) : flowsTo l l = true := by
  cases l <;> decide

/-- Theorem 2: Transitivity of the IFC lattice. -/
theorem flowsTo_trans (a b c : SecLabel)
    (hab : flowsTo a b = true) (hbc : flowsTo b c = true) :
    flowsTo a c = true := by
  cases a <;> cases b <;> cases c <;> simp_all [flowsTo, rank]

/-- Theorem 3: Antisymmetry of the IFC lattice. -/
theorem flowsTo_antisymm (a b : SecLabel)
    (hab : flowsTo a b = true) (hba : flowsTo b a = true) :
    a = b := by
  cases a <;> cases b <;> simp_all [flowsTo, rank]

/-- Theorem 4: Secrets (e.g., GH_TOKEN / GITHUB_TOKEN) can NEVER flow to public/agent sinks. -/
theorem secret_never_flows_to_public : flowsTo .secret .pub = false := by
  decide

/-- Theorem 5: Top-secret credentials can NEVER flow to public or internal sinks. -/
theorem topSecret_never_flows_to_public : flowsTo .topSecret .pub = false := by
  decide

theorem topSecret_never_flows_to_internal : flowsTo .topSecret .internal = false := by
  decide

/-- Two-level labeled execution state separating public agent workspace from secret credentials. -/
structure LabeledState (Pub Sec : Type) where
  pubData : Pub
  secData : Sec

/-- Low-equivalence: two states are indistinguishable to an untrusted agent iff their public parts match. -/
def lowEquiv {Pub Sec : Type} (s1 s2 : LabeledState Pub Sec) : Prop :=
  s1.pubData = s2.pubData

/-- A pure IFC-compliant step computes public output solely from public input. -/
def ifcStep {Pub Sec : Type} (fPub : Pub → Pub) (fSec : Pub → Sec → Sec)
    (s : LabeledState Pub Sec) : LabeledState Pub Sec :=
  { pubData := fPub s.pubData, secData := fSec s.pubData s.secData }

/-- Theorem 6 (Non-Interference): Any change to secret credentials cannot alter public output. -/
theorem non_interference {Pub Sec : Type}
    (fPub : Pub → Pub) (fSec : Pub → Sec → Sec)
    (s1 s2 : LabeledState Pub Sec)
    (h : lowEquiv s1 s2) :
    lowEquiv (ifcStep fPub fSec s1) (ifcStep fPub fSec s2) := by
  unfold lowEquiv ifcStep at *
  simp [h]

end ShipwrightKernel.IfcLattice
