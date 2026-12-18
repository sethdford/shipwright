/** Pure seeded Deterministic Simulation Testing (DST) schedule generator & invariant checker (F1). */

export type DstOp =
  | { readonly kind: "enqueue"; readonly runId: string; readonly dedupeKey: string }
  | { readonly kind: "claim"; readonly workerId: string; readonly leaseMs: number }
  | { readonly kind: "advance_clock"; readonly deltaMs: number }
  | { readonly kind: "heartbeat"; readonly workerId: string; readonly leaseMs: number }
  | { readonly kind: "journal_append"; readonly workerId: string; readonly eventType: string }
  | { readonly kind: "side_effect"; readonly workerId: string; readonly key: string }
  | { readonly kind: "stale_fence_attack"; readonly workerId: string }
  | {
      readonly kind: "complete";
      readonly workerId: string;
      readonly outcome: "succeeded" | "failed";
    }
  | { readonly kind: "crash_reopen" };

export interface DstTraceMetrics {
  readonly seed: number;
  readonly opsExecuted: number;
  readonly staleAttacksAttempted: number;
  readonly staleAttacksBlocked: number;
  readonly sideEffectsExecuted: number;
  readonly duplicateSideEffectsPrevented: number;
  readonly crashesSurvived: number;
  readonly activeOwnersViolationCount: number;
  readonly journalMonotonic: boolean;
}

export interface DstAuditResult {
  readonly passed: boolean;
  readonly violations: readonly string[];
}

/** Deterministic 32-bit Mulberry32 PRNG for reproducible chaos simulations. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORKERS = ["worker-a", "worker-b", "worker-c"] as const;

export function generateChaosSchedule(seed: number, stepCount = 40): DstOp[] {
  const rand = createSeededRng(seed);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)] as T;
  const ops: DstOp[] = [
    { kind: "enqueue", runId: `run-${seed}-0`, dedupeKey: `job-${seed}-0` },
    { kind: "claim", workerId: "worker-a", leaseMs: 1000 },
  ];
  for (let i = 0; i < stepCount; i++) {
    const roll = rand();
    const w = pick(WORKERS);
    if (roll < 0.14) {
      const idx = Math.floor(rand() * 3);
      ops.push({ kind: "enqueue", runId: `run-${seed}-${idx}`, dedupeKey: `job-${seed}-${idx}` });
    } else if (roll < 0.3) {
      ops.push({ kind: "claim", workerId: w, leaseMs: 500 + Math.floor(rand() * 1500) });
    } else if (roll < 0.45) {
      ops.push({ kind: "advance_clock", deltaMs: 250 + Math.floor(rand() * 1800) });
    } else if (roll < 0.56) {
      ops.push({ kind: "heartbeat", workerId: w, leaseMs: 1000 });
    } else if (roll < 0.68) {
      ops.push({ kind: "journal_append", workerId: w, eventType: `step.${i}` });
    } else if (roll < 0.8) {
      ops.push({ kind: "side_effect", workerId: w, key: `fx-${seed}-${Math.floor(rand() * 4)}` });
    } else if (roll < 0.9) {
      ops.push({ kind: "stale_fence_attack", workerId: w });
    } else if (roll < 0.95) {
      ops.push({ kind: "complete", workerId: w, outcome: rand() < 0.8 ? "succeeded" : "failed" });
    } else {
      ops.push({ kind: "crash_reopen" });
    }
  }
  return ops;
}

export function verifyDstInvariants(metrics: DstTraceMetrics): DstAuditResult {
  const violations: string[] = [];
  if (metrics.activeOwnersViolationCount > 0) {
    violations.push(
      `seed ${metrics.seed}: double-ownership detected (${metrics.activeOwnersViolationCount}x)`,
    );
  }
  if (metrics.staleAttacksBlocked !== metrics.staleAttacksAttempted) {
    violations.push(
      `seed ${metrics.seed}: stale fence bypass (${metrics.staleAttacksBlocked}/${metrics.staleAttacksAttempted} blocked)`,
    );
  }
  if (!metrics.journalMonotonic) {
    violations.push(`seed ${metrics.seed}: journal sequence lost monotonicity`);
  }
  return { passed: violations.length === 0, violations };
}
