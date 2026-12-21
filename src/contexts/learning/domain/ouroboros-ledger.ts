/**
 * Pure F1 Run Ledger failure cluster miner for Ouroboros (`ADR-0037`).
 * Maps recurring Run Ledger failure entries into bounded, non-kernel harness knobs.
 */

export interface LedgerFailureCluster {
  readonly clusterId: string;
  readonly failureClass: string;
  readonly occurrences: number;
  readonly targetPath: string;
  readonly proposedKnob: string;
  readonly rationale: string;
}

export interface RawLedgerEntry {
  readonly runId?: string;
  readonly stage?: string;
  readonly outcome?: string;
  readonly status?: string;
  readonly failureClass?: string;
  readonly error?: string;
  readonly reason?: string;
  readonly targetPath?: string;
  readonly proposedKnob?: string;
}

interface KnobMapping {
  readonly failureClass: string;
  readonly targetPath: string;
  readonly proposedKnob: string;
}

const KNOB_RULES: ReadonlyArray<readonly [RegExp, KnobMapping]> = [
  [
    /(budget|turn|timeout|starvation|max_turns)/,
    {
      failureClass: "budget-starvation",
      targetPath: "src/contexts/delivery/domain/bats-budget.ts",
      proposedKnob: "minTurns=6 for coupling>=5",
    },
  ],
  [
    /(clone|homogen|duplicate|converge)/,
    {
      failureClass: "attempt-homogenization",
      targetPath: "src/contexts/orchestration/domain/topology-selector.ts",
      proposedKnob: "threshold=0.80 orthogonal-reseed",
    },
  ],
  [
    /(context|truncat|token|window|overflow)/,
    {
      failureClass: "context-overflow",
      targetPath: "src/contexts/delivery/domain/context-folding.ts",
      proposedKnob: "headroomPct=25 fold-early",
    },
  ],
];

function safeStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function classifyLedgerFailure(entry: RawLedgerEntry): KnobMapping {
  const explicitTarget = safeStr(entry.targetPath);
  const failureClass = safeStr(entry.failureClass);
  const explicitKnob = safeStr(entry.proposedKnob);
  if (explicitTarget) {
    return {
      failureClass: failureClass || "explicit-target",
      targetPath: explicitTarget,
      proposedKnob: explicitKnob || "bounded-parameter-tune",
    };
  }
  const signal = [failureClass, safeStr(entry.error), safeStr(entry.reason), safeStr(entry.stage)]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const matched = KNOB_RULES.find(([re]) => re.test(signal));
  if (matched) return matched[1];
  return {
    failureClass: failureClass || "transient-retry",
    targetPath: "src/contexts/delivery/domain/loop-state.ts",
    proposedKnob: "backoffMultiplier=1.5",
  };
}

function isFailedLedgerEntry(e: RawLedgerEntry): boolean {
  const rawState = safeStr(e.outcome) || safeStr(e.status);
  const state = rawState.toLowerCase();
  if (state === "pass" || state === "passed" || state === "ok" || state === "success") return false;
  return Boolean(
    state === "fail" ||
      state === "failed" ||
      state === "error" ||
      safeStr(e.failureClass) ||
      safeStr(e.error),
  );
}

/** Mines recurring failure records from Run Ledger JSONL entries into bounded candidate clusters. */
export function mineLedgerFailureClusters(
  records: readonly RawLedgerEntry[],
): readonly LedgerFailureCluster[] {
  const buckets = new Map<string, { mapping: KnobMapping; count: number; samples: string[] }>();
  for (const rec of records) {
    if (!rec || typeof rec !== "object" || !isFailedLedgerEntry(rec)) continue;
    const mapping = classifyLedgerFailure(rec);
    const key = `${mapping.failureClass}::${mapping.targetPath}`;
    const existing = buckets.get(key);
    const sample = safeStr(rec.error) || safeStr(rec.reason) || mapping.failureClass;
    if (existing) {
      existing.count += 1;
      if (existing.samples.length < 3) existing.samples.push(sample);
    } else {
      buckets.set(key, { mapping, count: 1, samples: [sample] });
    }
  }
  return [...buckets.values()].map((b, idx) => ({
    clusterId: `${b.mapping.failureClass}-${idx + 1}`,
    failureClass: b.mapping.failureClass,
    occurrences: b.count,
    targetPath: b.mapping.targetPath,
    proposedKnob: b.mapping.proposedKnob,
    rationale: `${b.count} recurring ledger failure(s): ${b.samples.join("; ")}`,
  }));
}
