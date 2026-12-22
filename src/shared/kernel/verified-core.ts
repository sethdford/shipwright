/**
 * The safety decisions that production code calls, in a form that can be proved (ADR-0046).
 *
 * `bun tools/proofs/verified-core.ts` translates this file to Lean 4 and SMT-LIB. The theorems in
 * `lean/ShipwrightKernel/CoreTheorems.lean` are about that translation, so a change here that breaks a
 * promise breaks the proof. The translator accepts only what this file uses: one returned expression over
 * whole numbers and booleans. Numbers must be safe integers; callers convert or refuse anything else.
 */

/** A worker may write only while its own lease is the current one, unexpired, on unfinished work. */
export function leaseIsLive(
  finished: boolean,
  rowEpoch: number,
  fenceEpoch: number,
  expiresAt: number,
  now: number,
): boolean {
  return !finished && rowEpoch === fenceEpoch && now < expiresAt;
}

/** Work can be claimed only when it is unfinished, due, and nobody holds a live lease on it. */
export function leaseIsFree(
  finished: boolean,
  notBefore: number,
  expiresAt: number,
  now: number,
): boolean {
  return !finished && notBefore <= now && expiresAt <= now;
}

/** Every claim gets a new epoch, which is what makes the previous holder's fence token stale. */
export function nextEpoch(epoch: number): number {
  return epoch + 1;
}

/** Amounts are in millionths of a dollar. An incomplete ledger means that the spend is unknown. */
export function budgetAllows(
  ledgerComplete: boolean,
  spent: number,
  estimate: number,
  cap: number,
): boolean {
  return ledgerComplete && spent < cap && spent + estimate <= cap;
}

export function proofGate(
  proved: number,
  minProved: number,
  counterexamples: number,
  vacuous: number,
): boolean {
  return minProved <= proved && counterexamples === 0 && vacuous === 0;
}

export function patchGuardGate(
  exploits: number,
  shallowBypasses: number,
  cvesChecked: number,
  minCvesChecked: number,
): boolean {
  return exploits === 0 && shallowBypasses === 0 && minCvesChecked <= cvesChecked;
}

/** A change merges without a person only when all eight gates pass. */
export function pccAllowsMerge(
  spec: boolean,
  proofs: boolean,
  coverage: boolean,
  patchGuard: boolean,
  replay: boolean,
  mutation: boolean,
  review: boolean,
  receipt: boolean,
): boolean {
  return spec && proofs && coverage && patchGuard && replay && mutation && review && receipt;
}

export function autoMergeAllowed(
  highRiskFiles: number,
  linesChanged: number,
  filesChanged: number,
  redteamFailed: boolean,
  hasReceipt: boolean,
  testsPassed: boolean,
  auditPassed: boolean,
  appProofFailed: boolean,
  mergeRiskBlocked: boolean,
  reviewApproved: boolean,
  mutationOk: boolean,
  unsigned: boolean,
): boolean {
  return (
    highRiskFiles === 0 &&
    linesChanged <= 150 &&
    filesChanged <= 6 &&
    !redteamFailed &&
    hasReceipt &&
    testsPassed &&
    auditPassed &&
    !appProofFailed &&
    !mergeRiskBlocked &&
    reviewApproved &&
    mutationOk &&
    !unsigned
  );
}

/** The agent monitor admits a tool call only when it breaks none of its four rules. */
export function monitorAllows(
  hasBypassOrCredential: boolean,
  isEdit: boolean,
  isProtectedPath: boolean,
  isComplete: boolean,
  edits: number,
  testsFresh: boolean,
  isExternalWrite: boolean,
  untrustedReads: number,
  hasFencedAuth: boolean,
): boolean {
  return (
    !hasBypassOrCredential &&
    !(isEdit && isProtectedPath) &&
    !(isComplete && 0 < edits && !testsFresh) &&
    !(isExternalWrite && 0 < untrustedReads && !hasFencedAuth)
  );
}

/** A passing test run counts until the next edit or failing run. */
export function testsFreshAfter(
  isEdit: boolean,
  isTestFail: boolean,
  isTestPass: boolean,
  testsFresh: boolean,
): boolean {
  return isTestPass || (testsFresh && !isEdit && !isTestFail);
}

export function countAfter(happened: boolean, count: number): number {
  return happened ? count + 1 : count;
}

/** Data may reach a sink only when the sink is known, in purpose, and the data is trusted enough. */
export function flowAllowed(
  sinkInPurpose: boolean,
  inputRank: number,
  requiredRank: number,
): boolean {
  return sinkInPurpose && requiredRank <= inputRank;
}

/** `attempt` is 0 for the first start of an issue and N for its Nth retry. */
export function attemptAllowed(attempt: number, cap: number): boolean {
  return 0 <= attempt && attempt <= cap;
}

/** Whether another start may follow a failed `attempt`. The cap holds however high the settings go. */
export function retryAllowed(attempt: number, maxRetries: number, cap: number): boolean {
  return attempt < maxRetries && attempt < cap;
}

/** The first stage that is not settled runs next, so a stage never runs before the ones above it. */
export function stageSettled(enabled: boolean, complete: boolean, skipped: boolean): boolean {
  return !enabled || complete || skipped;
}

/** A repair changes the code, so what a check said before it no longer counts. */
export function countsAfterRepair(isCheck: boolean, settled: boolean): boolean {
  return settled && !isCheck;
}

/** An agent's patch enters the trusted checkout only when it was judged clean and fits the budgets. */
export function patchMayLand(
  onExpectedCommit: boolean,
  checkoutClean: boolean,
  violations: number,
  files: number,
  maxFiles: number,
  added: number,
  maxAdded: number,
  deleted: number,
  maxDeleted: number,
): boolean {
  return (
    onExpectedCommit &&
    checkoutClean &&
    violations === 0 &&
    files <= maxFiles &&
    added <= maxAdded &&
    deleted <= maxDeleted
  );
}
