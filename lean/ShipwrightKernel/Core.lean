/- Generated from src/shared/kernel/verified-core.ts by `bun run proofs:gen`. Do not edit. -/

namespace ShipwrightKernel.Core

def leaseIsLive (finished : Bool) (rowEpoch : Int) (fenceEpoch : Int) (expiresAt : Int) (now : Int) : Bool :=
  (((!finished) && (rowEpoch == fenceEpoch)) && (decide (now < expiresAt)))

def leaseIsFree (finished : Bool) (notBefore : Int) (expiresAt : Int) (now : Int) : Bool :=
  (((!finished) && (decide (notBefore <= now))) && (decide (expiresAt <= now)))

def nextEpoch (epoch : Int) : Int :=
  (epoch + 1)

def budgetAllows (ledgerComplete : Bool) (spent : Int) (estimate : Int) (cap : Int) : Bool :=
  ((ledgerComplete && (decide (spent < cap))) && (decide ((spent + estimate) <= cap)))

def proofGate (proved : Int) (minProved : Int) (counterexamples : Int) (vacuous : Int) : Bool :=
  (((decide (minProved <= proved)) && (counterexamples == 0)) && (vacuous == 0))

def patchGuardGate (exploits : Int) (shallowBypasses : Int) (cvesChecked : Int) (minCvesChecked : Int) : Bool :=
  (((exploits == 0) && (shallowBypasses == 0)) && (decide (minCvesChecked <= cvesChecked)))

def pccAllowsMerge (spec : Bool) (proofs : Bool) (coverage : Bool) (patchGuard : Bool) (replay : Bool) (mutation : Bool) (review : Bool) (receipt : Bool) : Bool :=
  (((((((spec && proofs) && coverage) && patchGuard) && replay) && mutation) && review) && receipt)

def autoMergeAllowed (highRiskFiles : Int) (linesChanged : Int) (filesChanged : Int) (redteamFailed : Bool) (hasReceipt : Bool) (testsPassed : Bool) (auditPassed : Bool) (appProofFailed : Bool) (mergeRiskBlocked : Bool) (reviewApproved : Bool) (mutationOk : Bool) (unsigned : Bool) : Bool :=
  ((((((((((((highRiskFiles == 0) && (decide (linesChanged <= 150))) && (decide (filesChanged <= 6))) && (!redteamFailed)) && hasReceipt) && testsPassed) && auditPassed) && (!appProofFailed)) && (!mergeRiskBlocked)) && reviewApproved) && mutationOk) && (!unsigned))

def monitorAllows (hasBypassOrCredential : Bool) (isEdit : Bool) (isProtectedPath : Bool) (isComplete : Bool) (edits : Int) (testsFresh : Bool) (isExternalWrite : Bool) (untrustedReads : Int) (hasFencedAuth : Bool) : Bool :=
  ((((!hasBypassOrCredential) && (!(isEdit && isProtectedPath))) && (!((isComplete && (decide (0 < edits))) && (!testsFresh)))) && (!((isExternalWrite && (decide (0 < untrustedReads))) && (!hasFencedAuth))))

def testsFreshAfter (isEdit : Bool) (isTestFail : Bool) (isTestPass : Bool) (testsFresh : Bool) : Bool :=
  (isTestPass || ((testsFresh && (!isEdit)) && (!isTestFail)))

def countAfter (happened : Bool) (count : Int) : Int :=
  (if happened then (count + 1) else count)

def flowAllowed (sinkInPurpose : Bool) (inputRank : Int) (requiredRank : Int) : Bool :=
  (sinkInPurpose && (decide (requiredRank <= inputRank)))

def attemptAllowed (attempt : Int) (cap : Int) : Bool :=
  ((decide (0 <= attempt)) && (decide (attempt <= cap)))

def retryAllowed (attempt : Int) (maxRetries : Int) (cap : Int) : Bool :=
  ((decide (attempt < maxRetries)) && (decide (attempt < cap)))

def stageSettled (enabled : Bool) (complete : Bool) (skipped : Bool) : Bool :=
  (((!enabled) || complete) || skipped)

def countsAfterRepair (isCheck : Bool) (settled : Bool) : Bool :=
  (settled && (!isCheck))

def patchMayLand (onExpectedCommit : Bool) (checkoutClean : Bool) (violations : Int) (files : Int) (maxFiles : Int) (added : Int) (maxAdded : Int) (deleted : Int) (maxDeleted : Int) : Bool :=
  (((((onExpectedCommit && checkoutClean) && (violations == 0)) && (decide (files <= maxFiles))) && (decide (added <= maxAdded))) && (decide (deleted <= maxDeleted)))

end ShipwrightKernel.Core
