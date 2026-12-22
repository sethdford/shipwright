/-!
Shipwright v14.0 Pillar 2 (ADR-0039): Machine-Checked Lean 4 Formalization of
Durability Lease Fence-Token Monotonicity & Single-Writer Exclusivity.
Zero `sorry`, zero extra axioms. This is a model written by hand. For theorems about the production
rule `leaseIsLive`, see `CoreTheorems.lean` (ADR-0046).
-/

namespace ShipwrightKernel.FenceToken

structure FenceState where
  currentEpoch : Nat
  deriving DecidableEq, Repr

/-- A write is accepted iff the lease epoch is active (> 0) and the fence token matches. -/
def writeAllowed (s : FenceState) (token : Nat) : Bool :=
  decide (s.currentEpoch > 0) && (token == s.currentEpoch)

/-- Lease takeover strictly advances the fence epoch by 1. -/
def takeover (s : FenceState) : FenceState :=
  { currentEpoch := s.currentEpoch + 1 }

/-- Theorem 0: Epoch 0 (uninitialized lease) rejects every token, matching `tcb-kernel-rs`. -/
theorem zero_epoch_always_rejected (token : Nat) :
    writeAllowed { currentEpoch := 0 } token = false := by
  simp [writeAllowed]

/-- Theorem 1: Takeover strictly increases the lease epoch. -/
theorem takeover_strictly_increases_epoch (s : FenceState) :
    (takeover s).currentEpoch > s.currentEpoch := by
  simp [takeover]

/-- Theorem 2: Any stale fence token (strictly below current epoch) is always rejected. -/
theorem stale_fence_always_rejected (s : FenceState) (token : Nat)
    (h : token < s.currentEpoch) :
    writeAllowed s token = false := by
  have hne : token ≠ s.currentEpoch := by omega
  simp [writeAllowed, hne]

/-- Theorem 3: After a lease takeover, the previous holder's fence token is immediately rejected. -/
theorem old_holder_rejected_after_takeover (s : FenceState) :
    writeAllowed (takeover s) s.currentEpoch = false := by
  apply stale_fence_always_rejected
  exact takeover_strictly_increases_epoch s

/-- Theorem 4: Single-live-writer exclusivity — any two accepted tokens in the same state are equal. -/
theorem single_live_writer_exclusivity (s : FenceState) (t1 t2 : Nat)
    (h1 : writeAllowed s t1 = true) (h2 : writeAllowed s t2 = true) :
    t1 = t2 := by
  simp only [writeAllowed, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at h1 h2
  omega

/-- Theorem 5: Iterated takeovers preserve strict monotonicity across arbitrary k >= 1 steps. -/
def takeoverN : Nat → FenceState → FenceState
  | 0, s => s
  | n + 1, s => takeover (takeoverN n s)

theorem takeoverN_epoch (n : Nat) (s : FenceState) :
    (takeoverN n s).currentEpoch = s.currentEpoch + n := by
  induction n with
  | zero => simp [takeoverN]
  | succ k ih =>
    simp [takeoverN, takeover, ih]
    omega

theorem stale_after_k_takeovers (k : Nat) (s : FenceState) (hk : k > 0) :
    writeAllowed (takeoverN k s) s.currentEpoch = false := by
  apply stale_fence_always_rejected
  rw [takeoverN_epoch]
  omega

end ShipwrightKernel.FenceToken
