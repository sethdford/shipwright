/**
 * Shipwright v17.0 Pillar 3 (ADR-0042): Pure F1 Continuous Runtime Attestation &
 * Drift-to-Rollback Verifier.
 *
 * Compares live production runtime fingerprints (binary SHA-256, config SHA-256,
 * schema digest, open egress ports, p99 latency SLO) against a pinned baseline,
 * and on drift compiles a Z3 QF_LIA safety proof verifying that automatic rollback
 * or quarantine preserves service quorum and stays within blast-radius bounds.
 */

export interface RuntimeBaseline {
  readonly service: string;
  readonly namespace: string;
  readonly expectedBinarySha256: string;
  readonly expectedConfigSha256: string;
  readonly expectedSchemaSha256: string;
  readonly allowedEgressPorts: readonly number[];
  readonly maxP99LatencyMs: number;
  readonly totalReplicas: number;
  readonly minQuorumReplicas: number;
  readonly maxBlastRadiusPct: number;
}

export interface LiveRuntimeSnapshot {
  readonly observedBinarySha256: string;
  readonly observedConfigSha256: string;
  readonly observedSchemaSha256: string;
  readonly observedEgressPorts: readonly number[];
  readonly observedP99LatencyMs: number;
  readonly affectedReplicas: number;
}

export interface RuntimeDriftReport {
  readonly clean: boolean;
  readonly drifts: readonly string[];
  readonly recommendedAction: "none" | "quarantine_and_rollback";
  readonly rollbackSmt2: string;
}

/** Evaluates live runtime posture against pinned baseline and compiles Z3 rollback safety proof. */
export function evaluateRuntimeDrift(
  baseline: RuntimeBaseline,
  live: LiveRuntimeSnapshot,
): RuntimeDriftReport {
  const drifts: string[] = [];
  if (live.observedBinarySha256 !== baseline.expectedBinarySha256) {
    drifts.push(
      `Binary SHA-256 drift: expected ${baseline.expectedBinarySha256.slice(0, 12)}, observed ${live.observedBinarySha256.slice(0, 12)}.`,
    );
  }
  if (live.observedConfigSha256 !== baseline.expectedConfigSha256) {
    drifts.push(
      `Config SHA-256 drift: expected ${baseline.expectedConfigSha256.slice(0, 12)}, observed ${live.observedConfigSha256.slice(0, 12)}.`,
    );
  }
  if (live.observedSchemaSha256 !== baseline.expectedSchemaSha256) {
    drifts.push("Live database schema hash diverged from attested migration baseline.");
  }
  const allowed = new Set(baseline.allowedEgressPorts);
  for (const port of live.observedEgressPorts) {
    if (!allowed.has(port)) {
      drifts.push(`Unauthorized runtime egress port ${port} detected.`);
    }
  }
  if (live.observedP99LatencyMs > baseline.maxP99LatencyMs) {
    drifts.push(
      `p99 latency SLO breach: ${live.observedP99LatencyMs}ms > ${baseline.maxP99LatencyMs}ms.`,
    );
  }
  const clean = drifts.length === 0;
  const rollbackSmt2 = compileDriftRollbackSmt(baseline, live.affectedReplicas);
  return {
    clean,
    drifts,
    recommendedAction: clean ? "none" : "quarantine_and_rollback",
    rollbackSmt2,
  };
}

/** Compiles Z3 QF_LIA proof that quarantining/rolling back drifted replicas preserves quorum & blast cap. */
export function compileDriftRollbackSmt(
  baseline: RuntimeBaseline,
  affectedReplicas: number,
): string {
  const total = Math.max(1, Math.trunc(baseline.totalReplicas));
  const affected = Math.max(0, Math.trunc(affectedReplicas));
  const minQ = Math.max(1, Math.trunc(baseline.minQuorumReplicas));
  const maxPct = Math.max(1, Math.trunc(baseline.maxBlastRadiusPct));
  return [
    "(set-logic QF_LIA)",
    "(declare-const total Int)",
    "(declare-const affected Int)",
    "(declare-const remaining Int)",
    "(declare-const min_quorum Int)",
    "(declare-const max_blast_pct Int)",
    `(assert (= total ${total}))`,
    `(assert (= affected ${affected}))`,
    "(assert (= remaining (- total affected)))",
    `(assert (= min_quorum ${minQ}))`,
    `(assert (= max_blast_pct ${maxPct}))`,
    "(assert (not (and (>= remaining min_quorum) (<= (* affected 100) (* total max_blast_pct)))))",
    "(check-sat)",
    "",
  ].join("\n");
}
