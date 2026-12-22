/**
 * Shipwright v13.0 Pillar 1 (ADR-0038): Pre-Execution Spec Lock, Eval-Arm Accountability & Corrections Gate.
 *
 * Red-team hardened (C1, C2, H10):
 *  - Runtime type guards & strict POSIX repo-relative path normalization (rejects `..`, leading `/`, NUL).
 *  - Fail-closed L5 commit ordering: if `lockCommit` is set (or `anchorLevel !== "L1_HASH"`), missing
 *    `lockCommitFiles` ALWAYS fails closed (`ORDERING_VIOLATION`), never downgrading to `LOCKED_NO_COMMIT`.
 *  - Audits ALL fenced ```prereg-arms and ```results-verdicts blocks, rejects pipe-only empty reasons,
 *    and requires real path/issue/section citations in `**where-fixed**`.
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
const GIT_SHA_RE = /^[a-f0-9]{7,40}$/i;

/** Normalizes a repo-relative POSIX path; returns null on traversal (`..`), absolute paths, or NUL. */
export function normalizeRepoRelPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.includes("\0")) return null;
  const posix = raw.replaceAll("\\", "/").replace(/\/+/g, "/").trim();
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) return null;
  const parts = posix.split("/").filter((seg) => seg.length > 0 && seg !== ".");
  if (parts.length === 0 || parts.some((seg) => seg === "..")) return null;
  return parts.join("/");
}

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
  const unanchored = input.lockCommit ? "L5_GIT_TIMESTAMP" : "L1_HASH";
  const anchorLevel: SpecLockRecord["anchorLevel"] = input.otsAnchored
    ? "L6_OTS_ANCHORED"
    : unanchored;
  return {
    schema: "spec-lock-1",
    lockId: `lock-${input.specSha256.slice(0, 12)}`,
    kind: input.kind ?? "acceptance_spec",
    specPath: normalizeRepoRelPath(input.specPath) ?? input.specPath,
    governsPath: normalizeRepoRelPath(input.governsPath) ?? input.governsPath,
    specSha256: input.specSha256.toLowerCase(),
    createdAt: input.createdAt,
    ...(input.lockCommit ? { lockCommit: input.lockCommit } : {}),
    anchorLevel,
    ...(input.supersedes ? { supersedes: input.supersedes } : {}),
  };
}

function verifyCommitOrder(
  specNorm: string,
  govNorm: string,
  lockCommit: string,
  lockCommitFiles: readonly string[] | undefined,
): SpecLockVerification {
  if (!GIT_SHA_RE.test(lockCommit) || !lockCommitFiles) {
    return {
      valid: false,
      status: "ORDERING_VIOLATION",
      reasons: [`Commit '${lockCommit}' could not be verified (L5 ordering fails closed).`],
    };
  }
  const normFiles = new Set(
    lockCommitFiles.map((f) => normalizeRepoRelPath(f)).filter((f): f is string => f !== null),
  );
  const hasSpec = normFiles.has(specNorm);
  const hasGoverns = normFiles.has(govNorm);
  if (hasSpec && !hasGoverns) {
    return {
      valid: true,
      status: "LOCKED_AND_ORDERED",
      reasons: [`Spec locked and ordered prior to '${govNorm}' at ${lockCommit}.`],
    };
  }
  const reasons: string[] = [];
  if (!hasSpec) reasons.push(`Lock commit ${lockCommit} does not contain '${specNorm}'.`);
  if (hasGoverns) {
    reasons.push(
      `Ordering violation: '${govNorm}' landed in same commit ${lockCommit} as '${specNorm}'.`,
    );
  }
  return { valid: false, status: "ORDERING_VIOLATION", reasons };
}

/** Verifies a pre-execution spec lock (fails closed on type confusion, traversal, drift, or L5 failure). */
export function verifySpecLock(input: {
  readonly lock: SpecLockRecord;
  readonly currentSpecSha256: string | null;
  readonly lockCommitFiles?: readonly string[];
}): SpecLockVerification {
  const { lock, currentSpecSha256, lockCommitFiles } = input;
  const specNorm = normalizeRepoRelPath(lock?.specPath);
  const govNorm = normalizeRepoRelPath(lock?.governsPath);
  const shaOk = typeof lock?.specSha256 === "string" && SHA256_RE.test(lock.specSha256);
  if (!specNorm || !govNorm || !shaOk) {
    return { valid: false, status: "INVALID_LOCK", reasons: ["Malformed lock paths or SHA-256."] };
  }
  if (
    typeof currentSpecSha256 !== "string" ||
    currentSpecSha256.toLowerCase() !== lock.specSha256.toLowerCase()
  ) {
    const got = typeof currentSpecSha256 === "string" ? currentSpecSha256.slice(0, 12) : "missing";
    return {
      valid: false,
      status: "HASH_MISMATCH",
      reasons: [
        `Spec '${specNorm}' drifted (expected ${lock.specSha256.slice(0, 12)}, got ${got}).`,
      ],
    };
  }
  const requiresCommit =
    Boolean(lock.lockCommit) || (lock.anchorLevel && lock.anchorLevel !== "L1_HASH");
  if (!requiresCommit) {
    return {
      valid: true,
      status: "LOCKED_NO_COMMIT",
      reasons: ["Spec SHA-256 matches lock (L1 hash verified; no L5 git commit ordering bound)."],
    };
  }
  const commit = typeof lock.lockCommit === "string" ? lock.lockCommit : "";
  return verifyCommitOrder(specNorm, govNorm, commit, lockCommitFiles);
}

function extractAllFencedBlocks(markdown: string, tag: string): readonly string[] {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^\`\`\`${escaped}\\s*\\r?\\n([\\s\\S]*?)^\\\`\\\`\\\`\\s*$`, "gm");
  const lines: string[] = [];
  for (const m of markdown.matchAll(re)) {
    const body = m[1] ?? "";
    for (const raw of body.split(/\r?\n/)) {
      const trimmed = raw.trim();
      if (trimmed.length > 0 && !trimmed.startsWith("#")) lines.push(trimmed);
    }
  }
  return lines;
}

function meaningfulText(raw: string): string {
  return raw.replaceAll("|", " ").trim();
}

function parseArmDeclarations(lines: readonly string[], violations: string[]): Map<string, string> {
  const arms = new Map<string, string>();
  for (const line of lines) {
    const parts = line.split("|").map((s) => s.trim());
    const id = parts[0] ?? "";
    const desc = meaningfulText(parts.slice(1).join(" "));
    if (!id || !/[a-zA-Z0-9]/.test(desc)) {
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
    const reason = meaningfulText(parts.slice(2).join(" "));
    if (!id || !VALID_VERDICTS.includes(rawVerdict)) {
      violations.push(
        `Invalid results-verdicts line '${line}' (verdict must be ${VALID_VERDICTS.join("|")}).`,
      );
      continue;
    }
    if (NEEDS_REASON.has(rawVerdict) && !/[a-zA-Z0-9]{3,}/.test(reason)) {
      violations.push(`Arm '${id}' verdict '${rawVerdict}' requires an explicit reason.`);
    }
    if (out.has(id)) violations.push(`Duplicate verdict for arm '${id}'.`);
    out.set(id, { verdict: rawVerdict, reason });
  }
  return out;
}

/** Audits ALL ```prereg-arms vs ```results-verdicts blocks for 100% non-dropping accountability. */
export function auditPreregArms(preregMarkdown: string, resultsMarkdown: string): PreregArmAudit {
  const violations: string[] = [];
  const counts: Record<ArmVerdict, number> = { alive: 0, dead: 0, void: 0, inconclusive: 0 };
  const armLines = extractAllFencedBlocks(preregMarkdown, "prereg-arms");
  const verdictLines = extractAllFencedBlocks(resultsMarkdown, "results-verdicts");
  if (armLines.length === 0) violations.push("Missing or empty ```prereg-arms block.");
  if (verdictLines.length === 0) violations.push("Missing or empty ```results-verdicts block.");
  const declared = parseArmDeclarations(armLines, violations);
  const verdicts = parseArmVerdicts(verdictLines, violations);
  let answeredCount = 0;
  for (const id of declared.keys()) {
    const v = verdicts.get(id);
    if (!v) violations.push(`Silent arm drop: declared arm '${id}' has no verdict in results.`);
    else {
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
const WHERE_FIXED_REF_RE = /(?:[\w.-]\/[\w.-]|#\d|§\s*\d)/;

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
      } else if (field === "where-fixed" && !WHERE_FIXED_REF_RE.test(m[1])) {
        violations.push(
          `Correction '${title}' '**where-fixed**' must cite a repo path, #issue, or §section.`,
        );
      }
    }
  }
  return { passed: violations.length === 0, entriesChecked: sections.length, violations };
}
