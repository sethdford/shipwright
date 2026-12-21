/**
 * Shipwright v13.0 Pillar 1 (ADR-0038): Pre-Execution Spec Lock, Eval-Arm Accountability & Corrections Gate.
 *
 * Ported from `sethdford/ai-research` v39.1.0 `honesty-kit` (`claim_lock.py`, `check_prereg_arms.py`,
 * `check_corrections.py`):
 *  - Separates pre-execution acceptance specs from downstream results/code via SHA-256 + commit
 *    ordering locks (a lock whose spec and implementation landed in one commit is flagged `unlocked`).
 *  - Enforces 100% eval-arm accounting: every arm declared in ```prereg-arms MUST receive a verdict
 *    in ```results-verdicts (`alive | dead | void | inconclusive`) with a mandatory reason for
 *    `void` / `inconclusive` — zero silent arm dropping.
 *  - Validates 5-question honesty entries (`claim`, `was`, `now`, `why`, `where-fixed`).
 */

export type ArmVerdict = "alive" | "dead" | "void" | "inconclusive";

export interface SpecLockRecord {
  readonly schema: "spec-lock-1";
  readonly lockId: string;
  readonly kind: "prereg" | "acceptance_spec" | "eval_manifest";
  readonly specPath: string;
  readonly governsPath: string;
  readonly specSha256: string;
  readonly createdAt: string;
  readonly lockCommit?: string;
  readonly anchorLevel: "L1_HASH" | "L5_GIT_TIMESTAMP" | "L6_OTS_ANCHORED";
  readonly supersedes?: string;
}

export interface SpecLockVerification {
  readonly valid: boolean;
  readonly status:
    | "LOCKED_AND_ORDERED"
    | "LOCKED_NO_COMMIT"
    | "HASH_MISMATCH"
    | "ORDERING_VIOLATION"
    | "INVALID_LOCK";
  readonly reasons: readonly string[];
}

export interface PreregArmAudit {
  readonly schema: "prereg-arms-1";
  readonly passed: boolean;
  readonly declaredCount: number;
  readonly answeredCount: number;
  readonly counts: Readonly<Record<ArmVerdict, number>>;
  readonly violations: readonly string[];
}

export interface CorrectionEntryAudit {
  readonly passed: boolean;
  readonly entriesChecked: number;
  readonly violations: readonly string[];
}

const VALID_VERDICTS: readonly ArmVerdict[] = ["alive", "dead", "void", "inconclusive"];
const NEEDS_REASON = new Set<ArmVerdict>(["void", "inconclusive"]);
const SHA256_RE = /^[a-f0-9]{64}$/i;

export function createSpecLockRecord(input: {
  readonly specPath: string;
  readonly governsPath: string;
  readonly specSha256: string;
  readonly createdAt: string;
  readonly kind?: SpecLockRecord["kind"];
  readonly lockCommit?: string;
  readonly otsAnchored?: boolean;
  readonly supersedes?: string;
}): SpecLockRecord {
  const anchorLevel: SpecLockRecord["anchorLevel"] = input.otsAnchored
    ? "L6_OTS_ANCHORED"
    : input.lockCommit
      ? "L5_GIT_TIMESTAMP"
      : "L1_HASH";
  return {
    schema: "spec-lock-1",
    lockId: `lock-${input.specSha256.slice(0, 12)}`,
    kind: input.kind ?? "acceptance_spec",
    specPath: input.specPath,
    governsPath: input.governsPath,
    specSha256: input.specSha256.toLowerCase(),
    createdAt: input.createdAt,
    ...(input.lockCommit ? { lockCommit: input.lockCommit } : {}),
    anchorLevel,
    ...(input.supersedes ? { supersedes: input.supersedes } : {}),
  };
}

function verifyCommitOrder(
  lock: SpecLockRecord,
  lockCommitFiles: readonly string[],
): SpecLockVerification {
  const hasSpec = lockCommitFiles.includes(lock.specPath);
  const hasGoverns = lockCommitFiles.includes(lock.governsPath);
  if (hasSpec && !hasGoverns) {
    return {
      valid: true,
      status: "LOCKED_AND_ORDERED",
      reasons: [`Spec locked and ordered prior to '${lock.governsPath}' at ${lock.lockCommit}.`],
    };
  }
  const reasons: string[] = [];
  if (!hasSpec) reasons.push(`Lock commit ${lock.lockCommit} does not contain '${lock.specPath}'.`);
  if (hasGoverns) {
    reasons.push(
      `Ordering violation: '${lock.governsPath}' landed in same lock commit ${lock.lockCommit} as '${lock.specPath}'.`,
    );
  }
  return { valid: false, status: "ORDERING_VIOLATION", reasons };
}

/**
 * Verifies a pre-execution spec lock against current spec SHA-256 and optional lock commit files.
 * Fails closed on hash mismatch, invalid SHA-256, or same-commit implementation landing.
 */
export function verifySpecLock(input: {
  readonly lock: SpecLockRecord;
  readonly currentSpecSha256: string | null;
  readonly lockCommitFiles?: readonly string[];
}): SpecLockVerification {
  const { lock, currentSpecSha256, lockCommitFiles } = input;
  if (!lock.specPath || !lock.governsPath || !SHA256_RE.test(lock.specSha256)) {
    return { valid: false, status: "INVALID_LOCK", reasons: ["Malformed lock record or SHA-256."] };
  }
  if (!currentSpecSha256 || currentSpecSha256.toLowerCase() !== lock.specSha256.toLowerCase()) {
    const got = currentSpecSha256 ? currentSpecSha256.slice(0, 12) : "missing";
    return {
      valid: false,
      status: "HASH_MISMATCH",
      reasons: [
        `Spec '${lock.specPath}' drifted (expected ${lock.specSha256.slice(0, 12)}, got ${got}).`,
      ],
    };
  }
  if (!lock.lockCommit || !lockCommitFiles) {
    return {
      valid: true,
      status: "LOCKED_NO_COMMIT",
      reasons: ["Spec SHA-256 matches lock (L1 hash verified; no L5 git commit ordering bound)."],
    };
  }
  return verifyCommitOrder(lock, lockCommitFiles);
}

function extractFencedBlock(markdown: string, tag: string): readonly string[] | null {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^\`\`\`${escaped}\\s*\\r?\\n([\\s\\S]*?)^\\\`\\\`\\\`\\s*$`, "m").exec(
    markdown,
  );
  if (!match?.[1]) return null;
  return match[1]
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
}

function parseArmDeclarations(lines: readonly string[], violations: string[]): Map<string, string> {
  const arms = new Map<string, string>();
  for (const line of lines) {
    const parts = line.split("|").map((s) => s.trim());
    const id = parts[0] ?? "";
    const desc = parts.slice(1).join(" | ").trim();
    if (!id || !desc) {
      violations.push(`Malformed prereg-arms line: '${line}' (expected 'ARM_ID | description').`);
      continue;
    }
    if (arms.has(id)) violations.push(`Duplicate declared arm '${id}'.`);
    arms.set(id, desc);
  }
  return arms;
}

function parseArmVerdicts(
  lines: readonly string[],
  violations: string[],
): Map<string, { readonly verdict: ArmVerdict; readonly reason: string }> {
  const out = new Map<string, { readonly verdict: ArmVerdict; readonly reason: string }>();
  for (const line of lines) {
    const parts = line.split("|").map((s) => s.trim());
    const id = parts[0] ?? "";
    const rawVerdict = (parts[1] ?? "").toLowerCase() as ArmVerdict;
    const reason = parts.slice(2).join(" | ").trim();
    if (!id || !VALID_VERDICTS.includes(rawVerdict)) {
      violations.push(
        `Invalid results-verdicts line '${line}' (verdict must be ${VALID_VERDICTS.join("|")}).`,
      );
      continue;
    }
    if (NEEDS_REASON.has(rawVerdict) && reason.length < 3) {
      violations.push(`Arm '${id}' verdict '${rawVerdict}' requires an explicit reason.`);
    }
    if (out.has(id)) violations.push(`Duplicate verdict for arm '${id}'.`);
    out.set(id, { verdict: rawVerdict, reason });
  }
  return out;
}

/** Audits ```prereg-arms vs ```results-verdicts for 100% non-dropping accountability. */
export function auditPreregArms(preregMarkdown: string, resultsMarkdown: string): PreregArmAudit {
  const violations: string[] = [];
  const counts: Record<ArmVerdict, number> = { alive: 0, dead: 0, void: 0, inconclusive: 0 };
  const armLines = extractFencedBlock(preregMarkdown, "prereg-arms");
  const verdictLines = extractFencedBlock(resultsMarkdown, "results-verdicts");
  if (!armLines || armLines.length === 0) {
    violations.push("Missing or empty ```prereg-arms block in pre-registration spec.");
  }
  if (!verdictLines || verdictLines.length === 0) {
    violations.push("Missing or empty ```results-verdicts block in results report.");
  }
  const declared = armLines
    ? parseArmDeclarations(armLines, violations)
    : new Map<string, string>();
  const verdicts = verdictLines
    ? parseArmVerdicts(verdictLines, violations)
    : new Map<string, { readonly verdict: ArmVerdict; readonly reason: string }>();
  let answeredCount = 0;
  for (const id of declared.keys()) {
    const v = verdicts.get(id);
    if (!v) {
      violations.push(`Silent arm drop: declared arm '${id}' has no verdict in results.`);
    } else {
      answeredCount += 1;
      counts[v.verdict] += 1;
    }
  }
  for (const id of verdicts.keys()) {
    if (!declared.has(id)) violations.push(`Undeclared arm '${id}' reported in results.`);
  }
  return {
    schema: "prereg-arms-1",
    passed: violations.length === 0 && declared.size > 0,
    declaredCount: declared.size,
    answeredCount,
    counts,
    violations,
  };
}

const REQUIRED_CORRECTION_FIELDS = ["claim", "was", "now", "why", "where-fixed"] as const;

/** Validates that every ## section in a CORRECTIONS ledger answers all 5 honesty questions. */
export function validateCorrectionsLedger(markdown: string): CorrectionEntryAudit {
  const sections = markdown
    .split(/^##\s+/m)
    .slice(1)
    .map((s) => s.trim())
    .filter(Boolean);
  const violations: string[] = [];
  if (sections.length === 0) {
    return { passed: false, entriesChecked: 0, violations: ["No correction entries found."] };
  }
  for (const sec of sections) {
    const title = sec.split(/\r?\n/)[0]?.trim() || "untitled";
    for (const field of REQUIRED_CORRECTION_FIELDS) {
      const m = new RegExp(`^-\\s*\\*\\*${field}\\*\\*:\\s*(.+)$`, "im").exec(sec);
      if (!m?.[1]?.trim()) {
        violations.push(`Correction '${title}' is missing required field '**${field}**:'.`);
      } else if (field === "where-fixed" && !/[/.#§]/.test(m[1])) {
        violations.push(
          `Correction '${title}' '**where-fixed**' must cite a file path or section.`,
        );
      }
    }
  }
  return { passed: violations.length === 0, entriesChecked: sections.length, violations };
}
