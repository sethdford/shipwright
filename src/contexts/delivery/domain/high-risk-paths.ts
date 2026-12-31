/** Which changed files make a PR wait for a person, whatever its checks say (ADR-0047, ADR-0055). */

const SENSITIVE_RE =
  /(?:^|\/)(?:\.claude\/hooks\/|tools\/arch\/|auth|security|crypto|billing|payment|migrations?\/|schema)/i;

/** Shell scripts, CI and its scripts, the proofs, the proved core, and which docs count as generated. */
const SELF_GOVERNING_DIR_RE =
  /(?:\.sh$|(?:^|\/)\.gitattributes$|(?:^|\/)(?:\.github\/|lean\/|src\/shared\/kernel\/|scripts\/ci\/))/i;

/** Files named for the gates, intake, breaker, merge rule, steward, proofs, receipts, trust or the retro. */
const SELF_GOVERNING_NAME_RE =
  /(?:gate|intake|breaker|merge|steward|proof|receipt|trust|retro)[^/]*$/i;

/** The same, in words for whoever writes a change. */
export const HIGH_RISK_NOTE =
  "A change also waits for a person when it touches a shell script, .gitattributes, .github/, scripts/ci/, src/shared/kernel/, lean/, tools/arch/, .claude/hooks/, or a file named for auth, security, crypto, billing, payment, migrations, schema, gate, intake, breaker, merge, steward, proof, receipt, trust or retro. When the requirements can be met as well without touching one, do that. Never copy code or leave out a requirement for it.";

/**
 * A change to any of these changes what Shipwright itself may do on its own, or touches code where a
 * quiet mistake is costly, so its PR always waits for a person, also when an agent proposed it.
 */
export function isHighRiskPath(path: string): boolean {
  return (
    SENSITIVE_RE.test(path) || SELF_GOVERNING_DIR_RE.test(path) || SELF_GOVERNING_NAME_RE.test(path)
  );
}

/** Why these files make a change wait for a person: one reason, or none. */
export function highRiskReasons(files: readonly string[]): string[] {
  const risky = files.filter(isHighRiskPath);
  return risky.length > 0 ? [`high-risk path(s) modified: ${risky.slice(0, 3).join(", ")}`] : [];
}
