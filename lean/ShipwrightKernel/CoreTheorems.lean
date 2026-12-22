import ShipwrightKernel.Core

/-!
Theorems about the code that production calls (ADR-0046). `ShipwrightKernel.Core` is generated from
`src/shared/kernel/verified-core.ts`, so these statements are about that file, not about a model
written by hand. The state machines below say how the callers use the functions; that part is a model.
-/

namespace ShipwrightKernel.CoreTheorems
open ShipwrightKernel.Core

/-! ## Leases: one row of the work queue, under any sequence of operations and any clock -/

structure Row where
  finished : Bool
  epoch : Int
  notBefore : Int
  expiresAt : Int

/-- What the queue does to a row. `now` is arbitrary in every step: clocks may jump or run backwards. -/
inductive Step : Row → Row → Prop
  | claim (r : Row) (now lease : Int)
      (h : leaseIsFree r.finished r.notBefore r.expiresAt now = true) :
      Step r { r with epoch := nextEpoch r.epoch, expiresAt := now + lease }
  | heartbeat (r : Row) (fence now lease : Int)
      (h : leaseIsLive r.finished r.epoch fence r.expiresAt now = true) :
      Step r { r with expiresAt := now + lease }
  | complete (r : Row) (fence now : Int)
      (h : leaseIsLive r.finished r.epoch fence r.expiresAt now = true) :
      Step r { r with finished := true }

inductive Reach : Row → Row → Prop
  | refl (r : Row) : Reach r r
  | tail {a b c : Row} : Reach a b → Step b c → Reach a c

theorem epoch_never_goes_back {a b : Row} (h : Reach a b) : a.epoch ≤ b.epoch := by
  induction h with
  | refl => exact Int.le_refl _
  | tail _ s ih => cases s <;> simp_all [nextEpoch] <;> omega

/-- Once someone else has claimed the work, the previous holder can never write again. -/
theorem superseded_worker_is_always_refused {r claimed later : Row} {now lease : Int}
    (hclaim : claimed = { r with epoch := nextEpoch r.epoch, expiresAt := now + lease })
    (hreach : Reach claimed later) (oldFence at_ : Int) (hold : oldFence ≤ r.epoch) :
    leaseIsLive later.finished later.epoch oldFence later.expiresAt at_ = false := by
  have h := epoch_never_goes_back hreach
  have hne : later.epoch ≠ oldFence := by simp [hclaim, nextEpoch] at h; omega
  simp [leaseIsLive, hne]

/-- A later claim never hands out a token that was in use before, so a token names one holder. -/
theorem every_claim_gets_a_new_token {claimed later : Row}
    (hreach : Reach claimed later) : claimed.epoch < nextEpoch later.epoch := by
  have h := epoch_never_goes_back hreach
  simp [nextEpoch]; omega

/-- At any instant all accepted writers hold the same token. -/
theorem one_live_token (r : Row) (f1 f2 now : Int)
    (h1 : leaseIsLive r.finished r.epoch f1 r.expiresAt now = true)
    (h2 : leaseIsLive r.finished r.epoch f2 r.expiresAt now = true) : f1 = f2 := by
  simp [leaseIsLive] at h1 h2; omega

theorem epochs_count_the_claims (epoch : Int) : nextEpoch epoch = epoch + 1 := rfl

theorem live_lease_cannot_be_taken (r : Row) (fence now : Int)
    (h : leaseIsLive r.finished r.epoch fence r.expiresAt now = true) :
    leaseIsFree r.finished r.notBefore r.expiresAt now = false := by
  simp [leaseIsLive] at h
  simp [leaseIsFree]; intros; omega

theorem expired_lease_cannot_write (r : Row) (fence now : Int) (h : r.expiresAt ≤ now) :
    leaseIsLive r.finished r.epoch fence r.expiresAt now = false := by
  simp [leaseIsLive]; intros; omega

theorem finished_stays_finished {a b : Row} (h : Reach a b) (hf : a.finished = true) :
    b.finished = true := by
  induction h with
  | refl => exact hf
  | tail _ s ih => cases s <;> simp_all

/-- Finished work is never written to or claimed again. -/
theorem finished_work_is_final {a b : Row} (h : Reach a b) (hf : a.finished = true)
    (fence now : Int) :
    leaseIsLive b.finished b.epoch fence b.expiresAt now = false ∧
    leaseIsFree b.finished b.notBefore b.expiresAt now = false := by
  simp [leaseIsLive, leaseIsFree, finished_stays_finished h hf]

theorem work_is_never_claimed_early (r : Row) (now : Int)
    (h : leaseIsFree r.finished r.notBefore r.expiresAt now = true) : r.notBefore ≤ now := by
  simp [leaseIsFree] at h; omega

/-- The rules are not so strict that nothing passes: free work can be claimed and then written to. -/
theorem free_work_can_be_claimed_and_written (epoch now lease : Int) (h : 0 < lease) :
    leaseIsFree false now now now = true ∧
    leaseIsLive false (nextEpoch epoch) (nextEpoch epoch) (now + lease) now = true := by
  simp [leaseIsFree, leaseIsLive]; omega

/-! ## Budget -/

/-- Runs admitted one after another, each costing at most its estimate. -/
inductive Spend (cap : Int) : Int → Int → Prop
  | none (s : Int) : Spend cap s s
  | run {s t : Int} (estimate actual : Int) (ledger : Bool) : Spend cap s t →
      budgetAllows ledger t estimate cap = true → actual ≤ estimate → Spend cap s (t + actual)

theorem spend_never_passes_the_cap {cap s t : Int} (h : Spend cap s t) (hs : s ≤ cap) :
    t ≤ cap := by
  induction h with
  | none => exact hs
  | run e a l _ ok ha ih => simp [budgetAllows] at ok; omega

/-- Without a good estimate, a run can pass the cap by less than its own cost and no more. -/
theorem overshoot_is_less_than_one_run (ledger : Bool) (spent estimate actual cap : Int)
    (h : budgetAllows ledger spent estimate cap = true) : spent + actual < cap + actual := by
  simp [budgetAllows] at h; omega

theorem spent_budget_admits_nothing (ledger : Bool) (spent estimate cap : Int)
    (h : cap ≤ spent) : budgetAllows ledger spent estimate cap = false := by
  simp [budgetAllows]; intros; omega

theorem unknown_spend_admits_nothing (spent estimate cap : Int) :
    budgetAllows false spent estimate cap = false := by simp [budgetAllows]

theorem estimate_may_land_on_the_cap (spent estimate : Int) (h : 0 < estimate) :
    budgetAllows true spent estimate (spent + estimate) = true := by
  simp [budgetAllows]; omega

/-! ## Merging without a person -/

theorem merge_needs_every_gate (a b c d e f g h : Bool) :
    pccAllowsMerge a b c d e f g h = true ↔
      a = true ∧ b = true ∧ c = true ∧ d = true ∧ e = true ∧ f = true ∧ g = true ∧ h = true := by
  cases a <;> cases b <;> cases c <;> cases d <;> cases e <;> cases f <;> cases g <;> cases h <;>
    decide

/-- A counterexample stops the merge whatever the other gates and the number of proofs say. -/
theorem counterexample_stops_merge (proved minProved cex vacuous : Int) (h : cex ≠ 0)
    (a c d e f g i : Bool) :
    pccAllowsMerge a (proofGate proved minProved cex vacuous) c d e f g i = false := by
  simp [pccAllowsMerge, proofGate, h]

theorem vacuous_or_missing_proof_stops_merge (proved minProved cex vacuous : Int)
    (h : vacuous ≠ 0 ∨ proved < minProved) (a c d e f g i : Bool) :
    pccAllowsMerge a (proofGate proved minProved cex vacuous) c d e f g i = false := by
  have hg : proofGate proved minProved cex vacuous = false := by
    simp [proofGate]; intros; omega
  simp [pccAllowsMerge, hg]

theorem vulnerability_stops_merge (exploits shallow checked minChecked : Int)
    (h : exploits ≠ 0 ∨ shallow ≠ 0 ∨ checked < minChecked) (a b c e f g i : Bool) :
    pccAllowsMerge a b c (patchGuardGate exploits shallow checked minChecked) e f g i = false := by
  have hg : patchGuardGate exploits shallow checked minChecked = false := by
    simp [patchGuardGate]; intros; omega
  simp [pccAllowsMerge, hg]

theorem clean_evidence_passes_its_gates (n m : Int) (h : m ≤ n) :
    proofGate n m 0 0 = true ∧ patchGuardGate 0 0 n m = true := by
  simp [proofGate, patchGuardGate, h]

/-- Everything that an automatic merge implies, for any input. -/
theorem auto_merge_implies_all_evidence (risk lines files : Int)
    (red hasR tests audit app blocked review mutation unsig : Bool)
    (h : autoMergeAllowed risk lines files red hasR tests audit app blocked review mutation unsig = true) :
    risk = 0 ∧ lines ≤ 150 ∧ files ≤ 6 ∧ red = false ∧ hasR = true ∧ tests = true ∧ audit = true ∧
      app = false ∧ blocked = false ∧ review = true ∧ mutation = true ∧ unsig = false := by
  simp [autoMergeAllowed] at h; simp [h]

theorem small_proven_change_can_auto_merge :
    autoMergeAllowed 0 150 6 false true true true false false true true false = true := by decide

/-! ## The agent monitor, over any sequence of tool calls -/

structure Call where
  bypass : Bool
  edit : Bool
  protectedPath : Bool
  complete : Bool
  testFail : Bool
  testPass : Bool
  externalWrite : Bool
  untrustedRead : Bool
  fenced : Bool

structure Monitor where
  edits : Int
  fresh : Bool
  untrusted : Int

def allows (s : Monitor) (c : Call) : Bool :=
  monitorAllows c.bypass c.edit c.protectedPath c.complete s.edits s.fresh c.externalWrite
    s.untrusted c.fenced

/-- A refused call changes nothing, as in `evaluateMonitorCall`. -/
def step (s : Monitor) (c : Call) : Monitor :=
  if allows s c then
    { edits := countAfter c.edit s.edits
      fresh := testsFreshAfter c.edit c.testFail c.testPass s.fresh
      untrusted := countAfter c.untrustedRead s.untrusted }
  else s

theorem protected_path_is_never_edited (s : Monitor) (c : Call)
    (he : c.edit = true) (hp : c.protectedPath = true) : allows s c = false := by
  simp [allows, monitorAllows, he, hp]

theorem bypass_is_never_allowed (s : Monitor) (c : Call) (h : c.bypass = true) :
    allows s c = false := by simp [allows, monitorAllows, h]

/-- After an edit, "complete" is refused until a test run passes, whatever happens in between. -/
theorem no_completion_with_untested_edits (s : Monitor) (e c : Call) (between : List Call)
    (h0 : 0 ≤ s.edits) (he : e.edit = true) (hep : e.testPass = false) (ha : allows s e = true)
    (hno : ∀ x ∈ between, x.testPass = false) (hc : c.complete = true) :
    allows (between.foldl step (step s e)) c = false := by
  have inv : ∀ (l : List Call) (m : Monitor), 0 < m.edits → m.fresh = false →
      (∀ x ∈ l, x.testPass = false) →
      0 < (l.foldl step m).edits ∧ (l.foldl step m).fresh = false := by
    intro l
    induction l with
    | nil => intro m h1 h2 _; exact ⟨h1, h2⟩
    | cons x xs ih =>
      intro m h1 h2 h3
      refine ih (step m x) ?_ ?_ (fun y hy => h3 y (List.mem_cons_of_mem _ hy))
      · unfold step countAfter; split <;> (try split) <;> simp_all <;> omega
      · have := h3 x List.mem_cons_self
        unfold step testsFreshAfter; split <;> simp_all
  have h1 : 0 < (step s e).edits := by simp [step, ha, countAfter, he]; omega
  have h2 : (step s e).fresh = false := by simp [step, ha, testsFreshAfter, he, hep]
  have h := inv between _ h1 h2 hno
  simp [allows, monitorAllows, hc, h.1, h.2]

theorem failing_run_blocks_completion (isEdit fresh ext fenced : Bool) (edits untrusted : Int)
    (h : 0 < edits) :
    monitorAllows false false false true edits (testsFreshAfter isEdit true false fresh) ext
      untrusted fenced = false := by
  simp [monitorAllows, testsFreshAfter, h]

theorem every_event_is_counted_once (n : Int) :
    countAfter true n = n + 1 ∧ countAfter false n = n := by simp [countAfter]

/-- After reading untrusted text, an external write without a fence is refused for good. -/
theorem no_unfenced_write_after_untrusted_read (s : Monitor) (u w : Call) (between : List Call)
    (h0 : 0 ≤ s.untrusted) (hu : u.untrustedRead = true) (ha : allows s u = true)
    (hw : w.externalWrite = true) (hf : w.fenced = false) :
    allows (between.foldl step (step s u)) w = false := by
  have inv : ∀ (l : List Call) (m : Monitor), 0 < m.untrusted →
      0 < (l.foldl step m).untrusted := by
    intro l
    induction l with
    | nil => intro m h; exact h
    | cons x xs ih =>
      intro m h
      refine ih (step m x) ?_
      unfold step countAfter; split <;> (try split) <;> simp_all <;> omega
  have h1 : 0 < (step s u).untrusted := by simp [step, ha, countAfter, hu]; omega
  have h := inv between _ h1
  simp [allows, monitorAllows, hw, hf, h]

theorem protected_path_can_be_read (edits untrusted : Int) (fresh : Bool) :
    monitorAllows false false true false edits fresh false untrusted false = true := by
  simp [monitorAllows]

/-- Ordinary work gets through: a clean call is allowed, and tests make completion possible. -/
theorem clean_work_is_allowed (edits untrusted : Int) :
    monitorAllows false true false false edits false false untrusted false = true ∧
    monitorAllows false false false true edits (testsFreshAfter false false true false) true
      untrusted true = true ∧
    monitorAllows false false false true 0 false true 0 false = true ∧
    testsFreshAfter false false false true = true := by
  simp [monitorAllows, testsFreshAfter]

/-! ## Information flow -/

theorem low_trust_never_reaches_a_stricter_sink (inPurpose : Bool) (input required : Int)
    (h : input < required) : flowAllowed inPurpose input required = false := by
  simp [flowAllowed]; intros; omega

theorem unknown_sink_gets_nothing (input required : Int) :
    flowAllowed false input required = false := by simp [flowAllowed]

theorem trusted_data_flows (rank : Int) : flowAllowed true rank rank = true := by
  simp [flowAllowed]

end ShipwrightKernel.CoreTheorems
