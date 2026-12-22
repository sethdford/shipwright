/** Generated from src/shared/kernel/verified-core.ts by `bun run proofs:gen`. Do not edit. */
export const VERIFIED_CORE_SMT = {
  leaseIsLive:
    "(define-fun leaseIsLive ((finished Bool) (rowEpoch Int) (fenceEpoch Int) (expiresAt Int) (now Int)) Bool (and (and (not finished) (= rowEpoch fenceEpoch)) (< now expiresAt)))",
  leaseIsFree:
    "(define-fun leaseIsFree ((finished Bool) (notBefore Int) (expiresAt Int) (now Int)) Bool (and (and (not finished) (<= notBefore now)) (<= expiresAt now)))",
  nextEpoch: "(define-fun nextEpoch ((epoch Int)) Int (+ epoch 1))",
  budgetAllows:
    "(define-fun budgetAllows ((ledgerComplete Bool) (spent Int) (estimate Int) (cap Int)) Bool (and (and ledgerComplete (< spent cap)) (<= (+ spent estimate) cap)))",
  proofGate:
    "(define-fun proofGate ((proved Int) (minProved Int) (counterexamples Int) (vacuous Int)) Bool (and (and (<= minProved proved) (= counterexamples 0)) (= vacuous 0)))",
  patchGuardGate:
    "(define-fun patchGuardGate ((exploits Int) (shallowBypasses Int) (cvesChecked Int) (minCvesChecked Int)) Bool (and (and (= exploits 0) (= shallowBypasses 0)) (<= minCvesChecked cvesChecked)))",
  pccAllowsMerge:
    "(define-fun pccAllowsMerge ((spec Bool) (proofs Bool) (coverage Bool) (patchGuard Bool) (replay Bool) (mutation Bool) (review Bool) (receipt Bool)) Bool (and (and (and (and (and (and (and spec proofs) coverage) patchGuard) replay) mutation) review) receipt))",
  autoMergeAllowed:
    "(define-fun autoMergeAllowed ((highRiskFiles Int) (linesChanged Int) (filesChanged Int) (redteamFailed Bool) (hasReceipt Bool) (testsPassed Bool) (auditPassed Bool) (appProofFailed Bool) (mergeRiskBlocked Bool) (reviewApproved Bool) (mutationOk Bool) (unsigned Bool)) Bool (and (and (and (and (and (and (and (and (and (and (and (= highRiskFiles 0) (<= linesChanged 150)) (<= filesChanged 6)) (not redteamFailed)) hasReceipt) testsPassed) auditPassed) (not appProofFailed)) (not mergeRiskBlocked)) reviewApproved) mutationOk) (not unsigned)))",
  monitorAllows:
    "(define-fun monitorAllows ((hasBypassOrCredential Bool) (isEdit Bool) (isProtectedPath Bool) (isComplete Bool) (edits Int) (testsFresh Bool) (isExternalWrite Bool) (untrustedReads Int) (hasFencedAuth Bool)) Bool (and (and (and (not hasBypassOrCredential) (not (and isEdit isProtectedPath))) (not (and (and isComplete (< 0 edits)) (not testsFresh)))) (not (and (and isExternalWrite (< 0 untrustedReads)) (not hasFencedAuth)))))",
  testsFreshAfter:
    "(define-fun testsFreshAfter ((isEdit Bool) (isTestFail Bool) (isTestPass Bool) (testsFresh Bool)) Bool (or isTestPass (and (and testsFresh (not isEdit)) (not isTestFail))))",
  countAfter:
    "(define-fun countAfter ((happened Bool) (count Int)) Int (ite happened (+ count 1) count))",
  flowAllowed:
    "(define-fun flowAllowed ((sinkInPurpose Bool) (inputRank Int) (requiredRank Int)) Bool (and sinkInPurpose (<= requiredRank inputRank)))",
  attemptAllowed:
    "(define-fun attemptAllowed ((attempt Int) (cap Int)) Bool (and (<= 0 attempt) (<= attempt cap)))",
  retryAllowed:
    "(define-fun retryAllowed ((attempt Int) (maxRetries Int) (cap Int)) Bool (and (< attempt maxRetries) (< attempt cap)))",
  stageSettled:
    "(define-fun stageSettled ((enabled Bool) (complete Bool) (skipped Bool)) Bool (or (or (not enabled) complete) skipped))",
  countsAfterRepair:
    "(define-fun countsAfterRepair ((isCheck Bool) (settled Bool)) Bool (and settled (not isCheck)))",
  patchMayLand:
    "(define-fun patchMayLand ((onExpectedCommit Bool) (checkoutClean Bool) (violations Int) (files Int) (maxFiles Int) (added Int) (maxAdded Int) (deleted Int) (maxDeleted Int)) Bool (and (and (and (and (and onExpectedCommit checkoutClean) (= violations 0)) (<= files maxFiles)) (<= added maxAdded)) (<= deleted maxDeleted)))",
} as const;
