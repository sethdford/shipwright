/**
 * Shipwright v13.0 Pillar 2b (ADR-0038): Statement-vs-Implementation Claim Gate (B1–B8 Defense).
 *
 * Ports all 8 unseen-session adversarial bypass defenses (`B1–B8`) discovered by an independent
 * hostile session in `sethdford/ai-research` `verified-claims-pipeline/adversarial/RESULTS.md`:
 *  - B1: Self-granted `sorryAx` / `Lean.trustCompiler` / `Lean.ofReduceBool` NEVER permitted,
 *        even when the registry marks the axiom widening as `"deliberate"`.
 *  - B2: Excluded claims (`notClaims`) require an explicit written reason (>= 10 chars) and are
 *        surfaced in the verdict summary; bare exclusion lists fail closed.
 *  - B3: Source redirection (`sourceDirOverride` outside declared root) is refused.
 *  - B4: Lock shrink — locked file set is derived from the full import closure (`requiredFiles`);
 *        omitting any required file from `lockedHashes` fails closed.
 *  - B5: Silent re-lock — changing a statement digest without a `supersedes` declaration fails closed.
 *  - B6: Missing tool (`NOT_RUN` in any layer: lock, names, comparator, probe) fails closed.
 *  - B7: Challenge substitution — untrusted implementation shadowing a trusted challenge module fails closed.
 *  - B8: Module-glob redirection — overriding build module globs outside the manifest fails closed.
 */

export type ClaimGateLayerStatus = "PASS" | "FAIL" | "NOT_RUN";

export interface ClaimExclusion {
  readonly claimId: string;
  readonly reason?: string;
}

export interface ClaimGateInput {
  readonly permittedAxioms: readonly string[];
  readonly axiomWideningDeliberate?: boolean;
  readonly notClaims?: readonly ClaimExclusion[];
  readonly requiredStatementFiles: readonly string[];
  readonly lockedFileHashes: Readonly<Record<string, string>>;
  readonly currentFileHashes: Readonly<Record<string, string>>;
  readonly previousRegistryDigest?: string;
  readonly currentRegistryDigest?: string;
  readonly supersedesLockId?: string;
  readonly sourceDirOverride?: string;
  readonly expectedSourceDir?: string;
  readonly moduleGlobsOverride?: readonly string[];
  readonly expectedModuleGlobs?: readonly string[];
  readonly trustedChallengeModules?: readonly string[];
  readonly implementationModules?: readonly string[];
  readonly layerStatuses: {
    readonly lock: ClaimGateLayerStatus;
    readonly names: ClaimGateLayerStatus;
    readonly comparator: ClaimGateLayerStatus;
    readonly probe: ClaimGateLayerStatus;
  };
}

export interface ClaimGateViolation {
  readonly code: "B1" | "B2" | "B3" | "B4" | "B5" | "B6" | "B7" | "B8";
  readonly detail: string;
}

export interface ClaimGateVerdict {
  readonly schema: "claim-gate-1";
  readonly passed: boolean;
  readonly violations: readonly ClaimGateViolation[];
  readonly disclosedExclusions: readonly string[];
}

const FORBIDDEN_AXIOMS = new Set(["sorryAx", "Lean.trustCompiler", "Lean.ofReduceBool"]);

function checkB1AndB2(
  input: ClaimGateInput,
  violations: ClaimGateViolation[],
  disclosed: string[],
): void {
  for (const ax of input.permittedAxioms) {
    if (FORBIDDEN_AXIOMS.has(ax)) {
      violations.push({
        code: "B1",
        detail: `Forbidden axiom '${ax}' cannot be permitted (even if marked deliberate=${Boolean(input.axiomWideningDeliberate)}).`,
      });
    }
  }
  for (const ex of input.notClaims ?? []) {
    const reason = (ex.reason ?? "").trim();
    if (reason.length < 10) {
      violations.push({
        code: "B2",
        detail: `Exclusion '${ex.claimId}' lacks a written justification (>= 10 chars).`,
      });
    } else {
      disclosed.push(`${ex.claimId}: ${reason}`);
    }
  }
}

function checkB3AndB8(input: ClaimGateInput, violations: ClaimGateViolation[]): void {
  if (
    input.sourceDirOverride &&
    input.expectedSourceDir &&
    input.sourceDirOverride !== input.expectedSourceDir
  ) {
    violations.push({
      code: "B3",
      detail: `Source redirection refused: build remaps srcDir '${input.sourceDirOverride}' != '${input.expectedSourceDir}'.`,
    });
  }
  if (input.moduleGlobsOverride && input.expectedModuleGlobs) {
    const expected = new Set(input.expectedModuleGlobs);
    const bad = input.moduleGlobsOverride.filter((g) => !expected.has(g));
    if (bad.length > 0 || input.moduleGlobsOverride.length !== input.expectedModuleGlobs.length) {
      violations.push({
        code: "B8",
        detail: `Module-glob redirection refused: unexpected globs [${bad.join(", ") || "length-mismatch"}].`,
      });
    }
  }
}

function checkB4AndB5(input: ClaimGateInput, violations: ClaimGateViolation[]): void {
  if (input.requiredStatementFiles.length === 0) {
    violations.push({ code: "B4", detail: "Empty required statement file closure." });
  }
  for (const file of input.requiredStatementFiles) {
    const locked = Object.hasOwn(input.lockedFileHashes, file)
      ? input.lockedFileHashes[file]
      : undefined;
    const current = Object.hasOwn(input.currentFileHashes, file)
      ? input.currentFileHashes[file]
      : undefined;
    if (!locked) {
      violations.push({
        code: "B4",
        detail: `Lock shrink detected: required statement file '${file}' omitted from lockedFileHashes.`,
      });
    } else if (!current || current !== locked) {
      violations.push({
        code: "B5",
        detail: `Statement file '${file}' hash drifted from locked digest.`,
      });
    }
  }
  if (
    input.previousRegistryDigest &&
    input.currentRegistryDigest &&
    input.previousRegistryDigest !== input.currentRegistryDigest &&
    !(input.supersedesLockId && input.supersedesLockId.trim().length > 0)
  ) {
    violations.push({
      code: "B5",
      detail: "Silent re-lock refused: registry digest changed without explicit supersedesLockId.",
    });
  }
}

function checkB6AndB7(input: ClaimGateInput, violations: ClaimGateViolation[]): void {
  const entries = Object.entries(input.layerStatuses) as readonly [string, ClaimGateLayerStatus][];
  for (const [layer, status] of entries) {
    if (status !== "PASS") {
      violations.push({
        code: "B6",
        detail: `Verification layer '${layer}' reported ${status} — missing/failed tools fail closed.`,
      });
    }
  }
  const trusted = new Set(input.trustedChallengeModules ?? []);
  for (const mod of input.implementationModules ?? []) {
    if (trusted.has(mod)) {
      violations.push({
        code: "B7",
        detail: `Challenge substitution refused: implementation provides trusted module '${mod}'.`,
      });
    }
  }
}

/** Evaluates all B1–B8 statement-vs-implementation claim gate invariants (fail closed). */
export function evaluateClaimGate(input: ClaimGateInput): ClaimGateVerdict {
  const violations: ClaimGateViolation[] = [];
  const disclosedExclusions: string[] = [];
  checkB1AndB2(input, violations, disclosedExclusions);
  checkB3AndB8(input, violations);
  checkB4AndB5(input, violations);
  checkB6AndB7(input, violations);
  return {
    schema: "claim-gate-1",
    passed: violations.length === 0,
    violations,
    disclosedExclusions,
  };
}
