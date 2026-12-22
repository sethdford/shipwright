import ShipwrightKernel.FenceToken
import ShipwrightKernel.IfcLattice
import ShipwrightKernel.DroTailCvar
import ShipwrightKernel.LratSoundness

/-!
Shipwright v14.0 Pillar 2 (ADR-0039): Root Verification Harness & Axiom Audit.
Compiles all four Shipwright TCB formalizations and prints exact axiom dependencies
for every theorem (`shipwright prove lean` verifies zero `sorryAx` and zero custom axioms).
-/

#print axioms ShipwrightKernel.FenceToken.zero_epoch_always_rejected
#print axioms ShipwrightKernel.FenceToken.takeover_strictly_increases_epoch
#print axioms ShipwrightKernel.FenceToken.stale_fence_always_rejected
#print axioms ShipwrightKernel.FenceToken.old_holder_rejected_after_takeover
#print axioms ShipwrightKernel.FenceToken.single_live_writer_exclusivity
#print axioms ShipwrightKernel.FenceToken.takeoverN_epoch
#print axioms ShipwrightKernel.FenceToken.stale_after_k_takeovers

#print axioms ShipwrightKernel.IfcLattice.flowsTo_refl
#print axioms ShipwrightKernel.IfcLattice.flowsTo_trans
#print axioms ShipwrightKernel.IfcLattice.flowsTo_antisymm
#print axioms ShipwrightKernel.IfcLattice.secret_never_flows_to_public
#print axioms ShipwrightKernel.IfcLattice.topSecret_never_flows_to_public
#print axioms ShipwrightKernel.IfcLattice.topSecret_never_flows_to_internal
#print axioms ShipwrightKernel.IfcLattice.non_interference

#print axioms ShipwrightKernel.DroTailCvar.dro_tail_ge_empirical
#print axioms ShipwrightKernel.DroTailCvar.dro_safe_implies_empirical_safe
#print axioms ShipwrightKernel.DroTailCvar.dro_monotone_in_epsilon
#print axioms ShipwrightKernel.DroTailCvar.dro_ceiling_never_underestimates
#print axioms ShipwrightKernel.DroTailCvar.dro_checked_none_when_alpha_zero

#print axioms ShipwrightKernel.LratSoundness.empty_clause_unsatisfiable
#print axioms ShipwrightKernel.LratSoundness.formula_with_empty_clause_unsat
#print axioms ShipwrightKernel.LratSoundness.unit_clause_forces_lit
#print axioms ShipwrightKernel.LratSoundness.complementary_lits_contradict
#print axioms ShipwrightKernel.LratSoundness.implied_clause_preserves_models
#print axioms ShipwrightKernel.LratSoundness.rup_complementary_units_unsat
