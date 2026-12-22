/**
 * Shipwright v13.0 Pillar 2b (ADR-0038): Statement-vs-Implementation Claim Gate (B1–B8 Defense).
 *
 * Red-team hardened (H7):
 *  - B1: Normalizes axioms (trim, lowercase, strip `_root_.`/namespace) and blocks `sorryAx`,
 *    `trustCompiler`, `ofReduceBool`, AND `ofReduceNat` in any spelling.
 *  - B3/B8: Fails closed if overrides exist without expected baseline, normalizes paths, and
 *    rejects duplicate globs (`["A", "A"]` dropping `"B"`).
 *  - B4/B5: Enforces 64-hex SHA-256 format on every hash and fails closed on missing current digest
 *    or weak `supersedesLockId`.
 *  - B6: Explicitly verifies all 4 mandatory layers (`lock`, `names`, `comparator`, `probe`).
 *  - B7: Normalizes module names and blocks submodule shadowing (`DerivedChallenge.Evil`).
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

const FORBIDDEN_AXIOM_TAILS = new Set(["sorryax", "trustcompiler", "ofreducebool", "ofreducenat"]);
const SHA256_RE = /^[a-f0-9]{64}$/i;
const REQUIRED_LAYERS = ["lock", "names", "comparator", "probe"] as const;

function normPath(raw: string): string {
  return raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/$/, "");
}

function normModule(raw: string): string {
  return raw
    .trim()
    .replace(/^_root_\./i, "")
    .replaceAll("/", ".")
    .replace(/\.lean$/i, "");
}

function checkB1AndB2(
  input: ClaimGateInput,
  violations: ClaimGateViolation[],
  disclosed: string[],
): void {
  for (const ax of input.permittedAxioms) {
    const cleaned = normModule(String(ax ?? "")).toLowerCase();
    const tail = cleaned.split(".").pop() ?? cleaned;
    if (FORBIDDEN_AXIOM_TAILS.has(cleaned) || FORBIDDEN_AXIOM_TAILS.has(tail)) {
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
  if (input.sourceDirOverride !== undefined) {
    if (
      !input.expectedSourceDir ||
      normPath(input.sourceDirOverride) !== normPath(input.expectedSourceDir)
    ) {
      violations.push({
        code: "B3",
        detail: `Source redirection refused: '${input.sourceDirOverride}' != '${input.expectedSourceDir ?? "<unset>"}'.`,
      });
    }
  }
  if (input.moduleGlobsOverride !== undefined) {
    if (!input.expectedModuleGlobs) {
      violations.push({
        code: "B8",
        detail: "Module-glob override provided without expectedModuleGlobs.",
      });
      return;
    }
    const expSet = new Set(input.expectedModuleGlobs.map((g) => g.trim()));
    const ovTrim = input.moduleGlobsOverride.map((g) => g.trim());
    const ovSet = new Set(ovTrim);
    const hasDup = ovSet.size !== ovTrim.length;
    const mismatch = ovSet.size !== expSet.size || [...ovSet].some((g) => !expSet.has(g));
    if (hasDup || mismatch) {
      violations.push({
        code: "B8",
        detail: "Module-glob redirection or duplicate-glob drop refused.",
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
    if (typeof locked !== "string" || !SHA256_RE.test(locked)) {
      violations.push({ code: "B4", detail: `Missing or non-SHA256 locked hash for '${file}'.` });
    } else if (
      typeof current !== "string" ||
      !SHA256_RE.test(current) ||
      current.toLowerCase() !== locked.toLowerCase()
    ) {
      violations.push({ code: "B5", detail: `Statement file '${file}' hash drifted or invalid.` });
    }
  }
  if (input.previousRegistryDigest) {
    const cur = input.currentRegistryDigest ?? "";
    const changed =
      !SHA256_RE.test(cur) || cur.toLowerCase() !== input.previousRegistryDigest.toLowerCase();
    const hasSupersedes =
      typeof input.supersedesLockId === "string" && input.supersedesLockId.trim().length >= 6;
    if (changed && !hasSupersedes) {
      violations.push({
        code: "B5",
        detail:
          "Silent re-lock or missing currentRegistryDigest refused without valid supersedesLockId.",
      });
    }
  }
}

function checkB6AndB7(input: ClaimGateInput, violations: ClaimGateViolation[]): void {
  const statuses = (input.layerStatuses ?? {}) as Record<string, unknown>;
  for (const layer of REQUIRED_LAYERS) {
    const status = Object.hasOwn(statuses, layer) ? statuses[layer] : "NOT_RUN";
    if (status !== "PASS") {
      violations.push({
        code: "B6",
        detail: `Verification layer '${layer}' reported ${String(status)} — fails closed.`,
      });
    }
  }
  const trusted = (input.trustedChallengeModules ?? []).map((m) => normModule(m).toLowerCase());
  for (const rawMod of input.implementationModules ?? []) {
    const mod = normModule(rawMod).toLowerCase();
    if (trusted.some((t) => mod === t || mod.startsWith(`${t}.`))) {
      violations.push({
        code: "B7",
        detail: `Challenge substitution refused: implementation shadows trusted module '${rawMod}'.`,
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
