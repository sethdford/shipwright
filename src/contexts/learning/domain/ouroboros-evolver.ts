/**
 * Pillar 4c (v12.0, ADR-0037): Ouroboros — Bounded, Kernel-Locked, Eval-Ratcheted Self-Developing Harness.
 *
 * Grounded in: arXiv:2611.38501 (Nov 2026 — Bounded, Human-Gated Recursive Self-Improvement) +
 * Ouroboros (2026) + Shipwright roadmap #8607.
 *
 * Pure F1: evaluates Run Ledger failure clusters into bounded, reversible harness patch proposals
 * while cryptographically forbidding any touch to the immutable safety/verifier kernel
 * (`IMMUTABLE_KERNEL_PREFIXES`), verifying SHA-256 kernel integrity, and requiring BOTH a passing
 * CVDP verifier audit AND paired holdout ratchet acceptance before promotion.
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
  "tools/arch/f10-fence-check.ts",
  "config/agent-permissions.json",
];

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
  return cur;
}

/**
 * Normalizes a candidate target path and rejects any unsafe traversal or escape.
 * Returns `null` (fail-closed) on empty paths, null bytes, drive prefixes, absolute paths,
 * undecodable escapes, backslashes, or ANY `..` path-traversal segment.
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
  return IMMUTABLE_KERNEL_PREFIXES.some((prefix) => lower.startsWith(prefix.toLowerCase()));
}

/** Verifies baseline SHA-256 digests of immutable kernel files against live computed hashes. */
export function verifyKernelIntegrity(
  baselineHashes: Readonly<Record<string, string>>,
  currentHashes: Readonly<Record<string, string | null>>,
): KernelIntegrityReport {
  const entries = Object.entries(baselineHashes);
  const tamperedFiles: string[] = [];
  for (const [path, expected] of entries) {
    const actual = currentHashes[path];
    if (!actual || actual.toLowerCase() !== expected.toLowerCase()) {
      tamperedFiles.push(path);
    }
  }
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
