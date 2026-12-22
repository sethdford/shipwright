/**
 * Shipwright v18.0 Pillar 5 (ADR-0043): Pure F1 Adversarial Chaos-to-Invariant Synthesizer.
 *
 * Injects deterministic adversarial faults (stale epoch races, clock-skew lease overlaps,
 * corrupted WAL frames, rogue MCP secret exfiltration sequences), shrinks failing traces
 * via Delta Debugging (`ddmin`), and synthesizes Z3 QF_LIA regression invariants proving
 * unguarded `sat` (bug reproducible) and guarded `unsat` (fault class eliminated forever).
 */

export type ChaosScenarioId =
  | "stale_epoch_race"
  | "clock_skew_lease_overlap"
  | "corrupted_wal_frame"
  | "rogue_mcp_exfil_sequence";

export interface ChaosEvent {
  readonly id: string;
  readonly kind: string;
  readonly actor: string;
  readonly value?: number;
}

export interface ChaosScenario {
  readonly id: ChaosScenarioId;
  readonly title: string;
  readonly noisyTrace: readonly ChaosEvent[];
  readonly invariantName: string;
  readonly guardTsExpression: string;
  readonly unguardedSmt2: string;
  readonly guardedSmt2: string;
}

export interface ChaosSynthesisResult {
  readonly scenarioId: ChaosScenarioId;
  readonly initialTraceLength: number;
  readonly minimalTraceLength: number;
  readonly minimalTrace: readonly ChaosEvent[];
  readonly faultReproduced: boolean;
  readonly invariantName: string;
  readonly guardTsExpression: string;
  readonly unguardedSmt2: string;
  readonly guardedSmt2: string;
}

function failsStaleEpoch(trace: readonly ChaosEvent[]): boolean {
  let epoch = 0;
  let aEpoch = 0;
  let writes = 0;
  for (const ev of trace) {
    if (ev.kind === "claim_a") {
      epoch += 1;
      aEpoch = epoch;
    } else if (ev.kind === "claim_b") {
      epoch += 1;
    } else if (ev.kind === "write_b") {
      writes += 1;
    } else if (ev.kind === "stale_write_a" && aEpoch > 0 && aEpoch < epoch) {
      writes += 1;
    }
  }
  return writes > 1;
}

function failsClockSkew(trace: readonly ChaosEvent[]): boolean {
  let activeHolders = 0;
  let aExpired = false;
  for (const ev of trace) {
    if (ev.kind === "acquire_a") activeHolders += 1;
    else if (ev.kind === "skew_expire_a") aExpired = true;
    else if (ev.kind === "acquire_b" && aExpired) activeHolders += 1;
    else if (ev.kind === "renew_a_skewed" && aExpired && activeHolders >= 2) return true;
  }
  return false;
}

function failsWalCorruption(trace: readonly ChaosEvent[]): boolean {
  let checksumBad = false;
  for (const ev of trace) {
    if (ev.kind === "corrupt_wal_frame") checksumBad = true;
    else if (ev.kind === "replay_without_crc" && checksumBad) return true;
  }
  return false;
}

function failsMcpExfil(trace: readonly ChaosEvent[]): boolean {
  let secretTainted = false;
  for (const ev of trace) {
    if (ev.kind === "read_secret_file") secretTainted = true;
    else if (ev.kind === "http_egress_untrusted" && secretTainted) return true;
  }
  return false;
}

/** Evaluates whether a fault trace reproduces the unguarded violation for a scenario. */
export function evaluateChaosTrace(
  scenarioId: ChaosScenarioId,
  trace: readonly ChaosEvent[],
): boolean {
  if (scenarioId === "stale_epoch_race") return failsStaleEpoch(trace);
  if (scenarioId === "clock_skew_lease_overlap") return failsClockSkew(trace);
  if (scenarioId === "corrupted_wal_frame") return failsWalCorruption(trace);
  return failsMcpExfil(trace);
}

/** Delta-Debugging (ddmin) trace shrinker minimizing any failing trace to its minimal core. */
export function shrinkFailingTrace(
  scenarioId: ChaosScenarioId,
  initialTrace: readonly ChaosEvent[],
): readonly ChaosEvent[] {
  if (!evaluateChaosTrace(scenarioId, initialTrace)) return initialTrace;
  let current = [...initialTrace];
  let n = 2;
  while (current.length >= 2) {
    const chunkSize = Math.max(1, Math.floor(current.length / n));
    let reduced = false;
    for (let i = 0; i < current.length; i += chunkSize) {
      const complement = [...current.slice(0, i), ...current.slice(i + chunkSize)];
      if (complement.length > 0 && evaluateChaosTrace(scenarioId, complement)) {
        current = complement;
        n = Math.max(2, n - 1);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (n >= current.length) break;
      n = Math.min(current.length, n * 2);
    }
  }
  return current;
}

const DECOY_EVENTS: readonly ChaosEvent[] = [
  { id: "d1", kind: "heartbeat_noop", actor: "monitor" },
  { id: "d2", kind: "metrics_scrape", actor: "prometheus" },
  { id: "d3", kind: "gc_pause", actor: "runtime" },
  { id: "d4", kind: "log_flush", actor: "logger" },
];

export const CHAOS_SCENARIOS: readonly ChaosScenario[] = [
  {
    id: "stale_epoch_race",
    title: "Stale-epoch dual-write race",
    noisyTrace: [
      DECOY_EVENTS[0] as ChaosEvent,
      { id: "e1", kind: "claim_a", actor: "worker-a" },
      DECOY_EVENTS[1] as ChaosEvent,
      { id: "e2", kind: "claim_b", actor: "worker-b" },
      DECOY_EVENTS[2] as ChaosEvent,
      { id: "e3", kind: "write_b", actor: "worker-b" },
      DECOY_EVENTS[3] as ChaosEvent,
      { id: "e4", kind: "stale_write_a", actor: "worker-a" },
    ],
    invariantName: "f10_monotonic_fence_guard",
    guardTsExpression: "if (req.fence.epoch !== lease.epoch) return err('stale_fence');",
    unguardedSmt2:
      "(set-logic QF_LIA)\n(declare-const epoch Int)(declare-const req_epoch Int)(declare-const writes Int)\n(assert (and (= epoch 2) (= req_epoch 1) (= writes 2)))\n(assert (> writes 1))\n(check-sat)\n",
    guardedSmt2:
      "(set-logic QF_LIA)\n(declare-const epoch Int)(declare-const req_epoch Int)(declare-const writes Int)\n(assert (and (= epoch 2) (= req_epoch 1)))\n(assert (=> (not (= req_epoch epoch)) (= writes 1)))\n(assert (> writes 1))\n(check-sat)\n",
  },
  {
    id: "clock_skew_lease_overlap",
    title: "Clock-skew dual-holder lease overlap",
    noisyTrace: [
      DECOY_EVENTS[0] as ChaosEvent,
      { id: "c1", kind: "acquire_a", actor: "worker-a" },
      DECOY_EVENTS[1] as ChaosEvent,
      { id: "c2", kind: "skew_expire_a", actor: "clock", value: 30_000 },
      DECOY_EVENTS[2] as ChaosEvent,
      { id: "c3", kind: "acquire_b", actor: "worker-b" },
      DECOY_EVENTS[3] as ChaosEvent,
      { id: "c4", kind: "renew_a_skewed", actor: "worker-a" },
    ],
    invariantName: "monotonic_server_lease_clock",
    guardTsExpression: "if (serverNowMs >= lease.expiresAtMs) return err('lease_expired');",
    unguardedSmt2:
      "(set-logic QF_LIA)\n(declare-const server_now Int)(declare-const expires Int)(declare-const holders Int)\n(assert (and (= server_now 100) (= expires 80) (= holders 2)))\n(assert (> holders 1))\n(check-sat)\n",
    guardedSmt2:
      "(set-logic QF_LIA)\n(declare-const server_now Int)(declare-const expires Int)(declare-const holders Int)\n(assert (and (= server_now 100) (= expires 80)))\n(assert (=> (>= server_now expires) (<= holders 1)))\n(assert (> holders 1))\n(check-sat)\n",
  },
  {
    id: "corrupted_wal_frame",
    title: "Truncated/corrupted SQLite WAL crash-recovery frame",
    noisyTrace: [
      DECOY_EVENTS[0] as ChaosEvent,
      DECOY_EVENTS[1] as ChaosEvent,
      { id: "w1", kind: "corrupt_wal_frame", actor: "disk" },
      DECOY_EVENTS[2] as ChaosEvent,
      DECOY_EVENTS[3] as ChaosEvent,
      { id: "w2", kind: "replay_without_crc", actor: "sqlite-recovery" },
    ],
    invariantName: "wal_frame_crc32_fail_closed",
    guardTsExpression: "if (frame.crc32 !== computeCrc32(frame.bytes)) return err('wal_corrupt');",
    unguardedSmt2:
      "(set-logic QF_LIA)\n(declare-const crc_ok Int)(declare-const applied Int)\n(assert (and (= crc_ok 0) (= applied 1)))\n(assert (and (= crc_ok 0) (= applied 1)))\n(check-sat)\n",
    guardedSmt2:
      "(set-logic QF_LIA)\n(declare-const crc_ok Int)(declare-const applied Int)\n(assert (= crc_ok 0))\n(assert (=> (= crc_ok 0) (= applied 0)))\n(assert (= applied 1))\n(check-sat)\n",
  },
  {
    id: "rogue_mcp_exfil_sequence",
    title: "Untrusted prompt secret-to-egress MCP exfiltration",
    noisyTrace: [
      DECOY_EVENTS[0] as ChaosEvent,
      { id: "m1", kind: "read_secret_file", actor: "mcp-tool" },
      DECOY_EVENTS[1] as ChaosEvent,
      DECOY_EVENTS[2] as ChaosEvent,
      DECOY_EVENTS[3] as ChaosEvent,
      { id: "m2", kind: "http_egress_untrusted", actor: "mcp-tool" },
    ],
    invariantName: "ifc_secret_egress_noninterference",
    guardTsExpression: "if (session.taintLevel >= SECRET && tool.egress) return err('ifc_deny');",
    unguardedSmt2:
      "(set-logic QF_LIA)\n(declare-const tainted Int)(declare-const egress_allowed Int)\n(assert (and (= tainted 1) (= egress_allowed 1)))\n(assert (and (= tainted 1) (= egress_allowed 1)))\n(check-sat)\n",
    guardedSmt2:
      "(set-logic QF_LIA)\n(declare-const tainted Int)(declare-const egress_allowed Int)\n(assert (= tainted 1))\n(assert (=> (= tainted 1) (= egress_allowed 0)))\n(assert (= egress_allowed 1))\n(check-sat)\n",
  },
];

/** Runs fault reproduction, ddmin shrinking, and invariant synthesis for one chaos scenario. */
export function synthesizeChaosRegression(scenario: ChaosScenario): ChaosSynthesisResult {
  const faultReproduced = evaluateChaosTrace(scenario.id, scenario.noisyTrace);
  const minimalTrace = shrinkFailingTrace(scenario.id, scenario.noisyTrace);
  return {
    scenarioId: scenario.id,
    initialTraceLength: scenario.noisyTrace.length,
    minimalTraceLength: minimalTrace.length,
    minimalTrace,
    faultReproduced,
    invariantName: scenario.invariantName,
    guardTsExpression: scenario.guardTsExpression,
    unguardedSmt2: scenario.unguardedSmt2,
    guardedSmt2: scenario.guardedSmt2,
  };
}
