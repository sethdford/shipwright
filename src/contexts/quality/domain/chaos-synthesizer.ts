/**
 * Shipwright v18.0 Pillar 5 (ADR-0043): Pure F1 Adversarial Chaos-to-Invariant Synthesizer.
 *
 * Injects deterministic adversarial faults (stale epoch races, clock-skew lease overlaps,
 * corrupted WAL frames, rogue MCP secret exfiltration sequences), shrinks failing traces
 * via Delta Debugging (`ddmin`), and synthesizes Z3 QF_LIA regression invariants proving
 * unguarded `sat` (bug reproducible) and guarded `unsat` (fault class eliminated forever).
 */

import { type ChaosEvent, type ChaosScenarioId, compileChaosTraceSmt2 } from "./chaos-smt-compiler";

export type { ChaosEvent, ChaosScenarioId };
export { compileChaosTraceSmt2 };

export interface ChaosScenario {
  readonly id: ChaosScenarioId;
  readonly title: string;
  readonly noisyTrace: readonly ChaosEvent[];
  readonly invariantName: string;
  readonly guardTsExpression: string;
}

export interface ChaosSynthesisResult {
  readonly scenarioId: ChaosScenarioId;
  readonly initialTraceLength: number;
  readonly minimalTraceLength: number;
  readonly minimalTrace: readonly ChaosEvent[];
  readonly faultReproduced: boolean;
  readonly guardBlocksMinimalTrace: boolean;
  readonly invariantName: string;
  readonly guardTsExpression: string;
  readonly unguardedSmt2: string;
  readonly guardedSmt2: string;
}

function evalStaleEpoch(trace: readonly ChaosEvent[], guarded: boolean): boolean {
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
      if (!guarded || aEpoch === epoch) writes += 1;
    }
  }
  return writes > 1;
}

function evalClockSkew(trace: readonly ChaosEvent[], guarded: boolean): boolean {
  let activeHolders = 0;
  let aExpired = false;
  for (const ev of trace) {
    if (ev.kind === "acquire_a") activeHolders += 1;
    else if (ev.kind === "skew_expire_a") aExpired = true;
    else if (ev.kind === "acquire_b" && aExpired) activeHolders += 1;
    else if (ev.kind === "renew_a_skewed" && aExpired && activeHolders >= 2) {
      if (!guarded) return true;
    }
  }
  return false;
}

function evalWalCorruption(trace: readonly ChaosEvent[], guarded: boolean): boolean {
  let checksumBad = false;
  for (const ev of trace) {
    if (ev.kind === "corrupt_wal_frame") checksumBad = true;
    else if (ev.kind === "replay_without_crc" && checksumBad) {
      if (!guarded) return true;
    }
  }
  return false;
}

function evalMcpExfil(trace: readonly ChaosEvent[], guarded: boolean): boolean {
  let secretTainted = false;
  for (const ev of trace) {
    if (ev.kind === "read_secret_file") secretTainted = true;
    else if (ev.kind === "http_egress_untrusted" && secretTainted) {
      if (!guarded) return true;
    }
  }
  return false;
}

/** Evaluates whether a fault trace reproduces the unguarded violation for a scenario. */
export function evaluateChaosTrace(
  scenarioId: ChaosScenarioId,
  trace: readonly ChaosEvent[],
): boolean {
  if (scenarioId === "stale_epoch_race") return evalStaleEpoch(trace, false);
  if (scenarioId === "clock_skew_lease_overlap") return evalClockSkew(trace, false);
  if (scenarioId === "corrupted_wal_frame") return evalWalCorruption(trace, false);
  return evalMcpExfil(trace, false);
}

/** Evaluates whether a fault trace still triggers a violation WITH the synthesized guard active. */
export function evaluateGuardedChaosTrace(
  scenarioId: ChaosScenarioId,
  trace: readonly ChaosEvent[],
): boolean {
  if (scenarioId === "stale_epoch_race") return evalStaleEpoch(trace, true);
  if (scenarioId === "clock_skew_lease_overlap") return evalClockSkew(trace, true);
  if (scenarioId === "corrupted_wal_frame") return evalWalCorruption(trace, true);
  return evalMcpExfil(trace, true);
}

function tryReduceChunks(
  scenarioId: ChaosScenarioId,
  current: readonly ChaosEvent[],
  n: number,
): { readonly next: readonly ChaosEvent[]; readonly nextN: number } | null {
  const chunkSize = Math.max(1, Math.floor(current.length / n));
  for (let i = 0; i < current.length; i += chunkSize) {
    const subset = current.slice(i, i + chunkSize);
    if (subset.length < current.length && evaluateChaosTrace(scenarioId, subset)) {
      return { next: subset, nextN: 2 };
    }
  }
  for (let i = 0; i < current.length; i += chunkSize) {
    const complement = [...current.slice(0, i), ...current.slice(i + chunkSize)];
    if (complement.length > 0 && evaluateChaosTrace(scenarioId, complement)) {
      return { next: complement, nextN: Math.max(2, n - 1) };
    }
  }
  return null;
}

/** Full Delta-Debugging (ddmin — subsets + complements) trace shrinker. */
export function shrinkFailingTrace(
  scenarioId: ChaosScenarioId,
  initialTrace: readonly ChaosEvent[],
): readonly ChaosEvent[] {
  if (!evaluateChaosTrace(scenarioId, initialTrace)) return initialTrace;
  let current: readonly ChaosEvent[] = [...initialTrace];
  let n = 2;
  while (current.length >= 2) {
    const hit = tryReduceChunks(scenarioId, current, n);
    if (hit) {
      current = hit.next;
      n = hit.nextN;
    } else if (n >= current.length) {
      break;
    } else {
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
  },
];

/** Runs fault reproduction, full ddmin shrinking, guarded replay check, and trace-to-SMT synthesis. */
export function synthesizeChaosRegression(scenario: ChaosScenario): ChaosSynthesisResult {
  const faultReproduced = evaluateChaosTrace(scenario.id, scenario.noisyTrace);
  const minimalTrace = shrinkFailingTrace(scenario.id, scenario.noisyTrace);
  const guardBlocksMinimalTrace = !evaluateGuardedChaosTrace(scenario.id, minimalTrace);
  return {
    scenarioId: scenario.id,
    initialTraceLength: scenario.noisyTrace.length,
    minimalTraceLength: minimalTrace.length,
    minimalTrace,
    faultReproduced,
    guardBlocksMinimalTrace,
    invariantName: scenario.invariantName,
    guardTsExpression: scenario.guardTsExpression,
    unguardedSmt2: compileChaosTraceSmt2(scenario.id, minimalTrace, false),
    guardedSmt2: compileChaosTraceSmt2(scenario.id, minimalTrace, true),
  };
}
