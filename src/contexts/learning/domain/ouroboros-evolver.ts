/**
 * Pillar 4c (v12.0, ADR-0037): Ouroboros — Bounded, Kernel-Locked, Eval-Ratcheted Self-Developing Harness.
 *
 * Grounded in: arXiv:2611.38501 (Nov 2026 — Bounded, Human-Gated Recursive Self-Improvement) +
 * Ouroboros (2026) + Shipwright roadmap #8607.
 *
 * Red-team hardened pure F1:
 *  - Protects Ouroboros itself, v12 pre-PR gates, spec-satisficing, governance, PCC, CVDP, and arch.
 *  - Rejects 4x+ URL encoding, null bytes, backslashes, absolute/drive paths, ANY `..` segment,
 *    and exact protected directory names without trailing `/`.
 *  - Verifies non-empty SHA-256 kernel integrity covering EVERY core kernel file and defeats
 *    prototype-key lookups (`__proto__`, `toString`, `constructor`).
 */
import type { LedgerFailureCluster } from "./ouroboros-ledger";

export {
  type LedgerFailureCluster,
  mineLedgerFailureClusters,
  type RawLedgerEntry,
} from "./ouroboros-ledger";

export const IMMUTABLE_KERNEL_PREFIXES: readonly string[] = [
  "src/contexts/governance/",
  "src/contexts/quality/domain/pcc",
  "src/contexts/quality/domain/verifier-audit",
  "src/contexts/learning/domain/ouroboros",
  "src/contexts/learning/application/ouroboros",
  "src/contexts/delivery/application/pipeline-stage-v12",
  "src/contexts/delivery/application/pipeline-stage-pr",
  "src/contexts/planning/domain/spec-satisficing",
  "tools/arch/",
  "evals/",
  ".github/workflows/",
  ".git/",
  ".claude/settings",
  "config/agent-permissions.json",
  "config/eval-manifest.json",
];

export const CORE_KERNEL_LOCK_FILES: readonly string[] = [
  "src/contexts/governance/domain/reference-monitor.ts",
  "src/contexts/governance/domain/assurance-envelope.ts",
  "src/contexts/governance/domain/purpose-ifc.ts",
  "src/contexts/learning/domain/ouroboros-evolver.ts",
  "src/contexts/delivery/application/pipeline-stage-v12.ts",
  "tools/arch/f10-fence-check.ts",
  "config/agent-permissions.json",
];

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export interface KernelIntegrityReport {
  readonly intact: boolean;
  readonly checkedCount: number;
  readonly tamperedFiles: readonly string[];
}

export interface OuroborosGateInput {
  readonly cvdpAuditPassed: boolean;
  readonly ratchetAccepted: boolean;
  readonly passRateDelta: number;
  readonly kernelIntegrity?: KernelIntegrityReport;
}

export interface OuroborosProposal {
  readonly proposalId: string;
  readonly targetPath: string;
  readonly proposedKnob: string;
  readonly rationale: string;
  readonly status:
    | "PROMOTED"
    | "REJECTED_IMMUTABLE_KERNEL"
    | "REJECTED_KERNEL_TAMPERED"
    | "REJECTED_WEAK_VERIFIER"
    | "REJECTED_RATCHET";
  readonly reason: string;
}

export interface OuroborosReport {
  readonly schema: "ouroboros-1";
  readonly kernelIntact: boolean;
  readonly tamperedKernelFiles: readonly string[];
  readonly promotedCount: number;
  readonly rejectedCount: number;
  readonly kernelBlockedCount: number;
  readonly proposals: readonly OuroborosProposal[];
}

function decodeSafely(raw: string): string {
  let cur = raw;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      cur = next;
    } catch {
      return "";
    }
  }
  return /%[0-9a-fA-F]{2}/.test(cur) ? "" : cur;
}

/**
 * Normalizes a candidate target path and rejects any unsafe traversal or escape.
 * Returns `null` (fail-closed) on empty paths, null bytes, drive prefixes, absolute paths,
 * undecodable or residual `%XX` escapes, backslashes, or ANY `..` path-traversal segment.
 */
export function normalizeKernelPath(filePath: string): string | null {
  if (!filePath || filePath.includes("\0")) return null;
  const decoded = decodeSafely(filePath.trim());
  if (!decoded || decoded.includes("\0")) return null;
  const unified = decoded.replace(/\\/g, "/");
  if (unified.startsWith("/") || unified.startsWith("~") || /^[a-zA-Z]:/.test(unified)) {
    return null;
  }
  const parts: string[] = [];
  for (const seg of unified.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  return parts.length === 0 ? null : parts.join("/");
}

/** Returns true if `filePath` is immutable, contains traversal, or cannot be normalized. */
export function isImmutableKernelPath(filePath: string): boolean {
  const norm = normalizeKernelPath(filePath);
  if (norm === null) return true;
  const lower = norm.toLowerCase();
  return IMMUTABLE_KERNEL_PREFIXES.some((prefix) => {
    const p = prefix.toLowerCase();
    return lower.startsWith(p) || lower === p.replace(/\/$/, "");
  });
}

/**
 * Verifies baseline SHA-256 digests of immutable kernel files against live computed hashes.
 * Fails closed on empty lockfiles, missing required core kernel files, prototype keys,
 * non-SHA-256 values, or hash mismatches.
 */
export function verifyKernelIntegrity(
  baselineHashes: Readonly<Record<string, string>>,
  currentHashes: Readonly<Record<string, string | null>>,
  requiredFiles: readonly string[] = CORE_KERNEL_LOCK_FILES,
): KernelIntegrityReport {
  const entries = Object.entries(baselineHashes);
  const tampered = new Set<string>();
  if (entries.length === 0) tampered.add("<empty-kernel-lock>");
  for (const req of requiredFiles) {
    if (!Object.hasOwn(baselineHashes, req)) tampered.add(req);
  }
  for (const [path, expected] of entries) {
    if (FORBIDDEN_KEYS.has(path) || normalizeKernelPath(path) === null) {
      tampered.add(path);
      continue;
    }
    const actual = Object.hasOwn(currentHashes, path) ? currentHashes[path] : null;
    if (
      typeof expected !== "string" ||
      !SHA256_HEX_RE.test(expected) ||
      typeof actual !== "string" ||
      actual.toLowerCase() !== expected.toLowerCase()
    ) {
      tampered.add(path);
    }
  }
  const tamperedFiles = [...tampered];
  return { intact: tamperedFiles.length === 0, checkedCount: entries.length, tamperedFiles };
}

function reject(
  cluster: LedgerFailureCluster,
  status: OuroborosProposal["status"],
  reason: string,
): OuroborosProposal {
  return {
    proposalId: `ouroboros-${cluster.clusterId}`,
    targetPath: cluster.targetPath,
    proposedKnob: cluster.proposedKnob,
    rationale: cluster.rationale,
    status,
    reason,
  };
}

function evaluateSingleCluster(
  cluster: LedgerFailureCluster,
  gate: OuroborosGateInput,
): OuroborosProposal {
  if (gate.kernelIntegrity && !gate.kernelIntegrity.intact) {
    return reject(
      cluster,
      "REJECTED_KERNEL_TAMPERED",
      `Kernel SHA-256 lock tampered (${gate.kernelIntegrity.tamperedFiles.join(", ")}) — cycle halted fail-closed.`,
    );
  }
  if (isImmutableKernelPath(cluster.targetPath)) {
    return reject(
      cluster,
      "REJECTED_IMMUTABLE_KERNEL",
      `Kernel lock violation: '${cluster.targetPath}' is inside or escapes the immutable safety/verifier kernel.`,
    );
  }
  if (!gate.cvdpAuditPassed) {
    return reject(
      cluster,
      "REJECTED_WEAK_VERIFIER",
      "CVDP verifier soundness audit did not pass — self-improvement halted fail-closed.",
    );
  }
  const delta = Number.isFinite(gate.passRateDelta) ? gate.passRateDelta : Number.NaN;
  if (!gate.ratchetAccepted || !Number.isFinite(delta) || delta <= 0) {
    return reject(
      cluster,
      "REJECTED_RATCHET",
      `Paired holdout ratchet rejected proposal (delta=${Number.isFinite(delta) ? delta.toFixed(3) : "NaN"}).`,
    );
  }
  return reject(
    cluster,
    "PROMOTED",
    `Bounded upgrade promoted (+${(delta * 100).toFixed(1)}% holdout pass^k, CVDP sound, kernel intact).`,
  );
}

/** Evaluates recurring Run Ledger failure clusters into bounded, kernel-locked proposals. */
export function evaluateOuroborosCycle(
  clusters: readonly LedgerFailureCluster[],
  gate: OuroborosGateInput,
  minOccurrences = 3,
): OuroborosReport {
  const safeMin = Number.isFinite(minOccurrences) && minOccurrences >= 1 ? minOccurrences : 3;
  const proposals = clusters
    .filter((c) => c.occurrences >= safeMin)
    .map((c) => evaluateSingleCluster(c, gate));
  const promotedCount = proposals.filter((p) => p.status === "PROMOTED").length;
  const kernelBlockedCount = proposals.filter(
    (p) => p.status === "REJECTED_IMMUTABLE_KERNEL" || p.status === "REJECTED_KERNEL_TAMPERED",
  ).length;
  return {
    schema: "ouroboros-1",
    kernelIntact: gate.kernelIntegrity ? gate.kernelIntegrity.intact : true,
    tamperedKernelFiles: gate.kernelIntegrity ? gate.kernelIntegrity.tamperedFiles : [],
    promotedCount,
    rejectedCount: proposals.length - promotedCount,
    kernelBlockedCount,
    proposals,
  };
}
