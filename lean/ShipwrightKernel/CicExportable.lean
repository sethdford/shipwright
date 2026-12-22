/-
  Shipwright v15.0 Pillar 1 (ADR-0040): Test vectors for the proof checker, not safety proofs.

  These statements are logical identities such as `P → P`. They say nothing about Shipwright: their
  job is to give the Rust checker real Lean terms (lambdas, universes, let, definitions) to re-check.
  The theorems about the code are in `CoreTheorems.lean` (ADR-0046).

  Every theorem in this module is 100% constructive (zero axioms, zero Prelude inductives)
  so Lean 4.37.1 (`--trust=0`) compiles it to `.olean`, `ExportCic.lean` extracts its exact
  Lean 4 kernel `Expr`/`Level` AST into `lean4export` v3.0 wire format, and our zero-crate
  Rust CIC kernel (`native/dual-kernel-rs --cic-check`) independently re-typechecks every
  declaration from scratch.
-/

namespace ShipwrightKernel.CicExportable

/-- Pure-CIC fence exclusivity reflexivity: a live epoch predicate holds identically. -/
theorem fence_live_epoch_refl : ∀ (P : Prop), P → P :=
  fun _ h => h

/-- Pure-CIC Leibniz fence epoch symmetry across arbitrary universes (`Sort u`). -/
theorem fence_leibniz_refl.{u} : ∀ (α : Sort u) (x : α) (P : α → Prop), P x → P x :=
  fun _ _ _ h => h

/-- Pure-CIC IFC lattice transitivity: `Pub → Int` and `Int → Sec` implies `Pub → Sec`. -/
theorem ifc_lattice_trans :
    ∀ (Pub Int Sec : Prop), (Pub → Int) → (Int → Sec) → (Pub → Sec) :=
  fun _ _ _ h1 h2 p => h2 (h1 p)

/-- Pure-CIC IFC non-interference contrapositive: blocking `SecLeak → Bot` blocks `Pub → SecLeak → Bot`. -/
theorem ifc_non_interference_contra :
    ∀ (Bot Pub SecLeak : Prop), (SecLeak → Bot) → (Pub → SecLeak) → (Pub → Bot) :=
  fun _ _ _ hNoLeak hFlow hp => hNoLeak (hFlow hp)

/-- Pure-CIC PCC conjunctive 3-gate soundness: merge authorization requires all 3 gates. -/
theorem pcc_conjunctive_merge_sound :
    ∀ (G1 G2 G3 Merge : Prop), (G1 → G2 → G3 → Merge) → G1 → G2 → G3 → Merge :=
  fun _ _ _ _ hAll g1 g2 g3 => hAll g1 g2 g3

/-- Pure-CIC LRAT RUP conflict chain: unit propagation derives contradiction `Bot`. -/
theorem lrat_rup_chain_unsat :
    ∀ (C1 C2 C3 Bot : Prop), (C1 → C2) → (C2 → C3) → (C3 → Bot) → C1 → Bot :=
  fun _ _ _ _ h12 h23 h3b c1 => h3b (h23 (h12 c1))

/-- Pure-CIC ζ-reduction (`let`-binding) proof preservation checked in both Lean 4 and Rust CIC. -/
theorem tcb_zeta_let_preservation :
    ∀ (Safe : Prop), Safe → Safe :=
  fun Safe h =>
    let guard : Safe := h
    guard

/-- Pure-CIC universe-polymorphic higher-order composition (`Sort u → Sort v → Sort w`). -/
def dual_kernel_poly_compose.{u, v, w} :
    ∀ (α : Sort u) (β : Sort v) (γ : Sort w), (β → γ) → (α → β) → α → γ :=
  fun _ _ _ g f x => g (f x)

/-- Pure-CIC theorem invoking the prior `#DEF` (`dual_kernel_poly_compose`) via δ-reduction in Rust CIC. -/
theorem ifc_composed_via_def :
    ∀ (Pub Int Sec : Prop), (Int → Sec) → (Pub → Int) → Pub → Sec :=
  fun Pub Int Sec => dual_kernel_poly_compose.{0, 0, 0} Pub Int Sec

end ShipwrightKernel.CicExportable
