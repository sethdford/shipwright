/** Which changed files make a PR wait for a person, whatever its checks say (ADR-0047, ADR-0055). */

const SENSITIVE_RE =
  /(?:^|\/)(?:\.claude\/hooks\/|tools\/arch\/|auth|security|crypto|billing|payment|migrations?\/|schema)/i;

/** Shell scripts, CI and its scripts, the proofs and the proved core. */
const SELF_GOVERNING_DIR_RE =
  /(?:\.sh$|(?:^|\/)(?:\.github\/|lean\/|src\/shared\/kernel\/|scripts\/ci\/))/i;

/** Files named for the gates, intake, breaker, merge rule, steward, proofs, receipts, trust or the retro. */
const SELF_GOVERNING_NAME_RE =
  /(?:gate|intake|breaker|merge|steward|proof|receipt|trust|retro)[^/]*$/i;

/**
 * A change to any of these changes what Shipwright itself may do on its own, or touches code where a
 * quiet mistake is costly, so its PR always waits for a person, also when an agent proposed it.
 */
export function isHighRiskPath(path: string): boolean {
  return (
    SENSITIVE_RE.test(path) || SELF_GOVERNING_DIR_RE.test(path) || SELF_GOVERNING_NAME_RE.test(path)
  );
}
