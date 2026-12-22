/**
 * Shipwright v18.0 Pillar 5 (ADR-0043): Pure F1 Dynamic Trace-to-SMT QF_LIA Compiler
 * for Adversarial Chaos-to-Invariant Synthesis.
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

function compileStaleEpochTraceSmt(trace: readonly ChaosEvent[], guarded: boolean): string {
  const m = trace.length;
  const lines = ["(set-logic QF_LIA)"];
  for (let t = 0; t <= m; t++) {
    lines.push(
      `(declare-const ep_${t} Int) (declare-const aep_${t} Int) (declare-const wr_${t} Int)`,
    );
  }
  lines.push("(assert (and (= ep_0 0) (= aep_0 0) (= wr_0 0)))");
  for (let t = 0; t < m; t++) {
    const k = trace[t]?.kind ?? "";
    if (k === "claim_a") {
      lines.push(
        `(assert (and (= ep_${t + 1} (+ ep_${t} 1)) (= aep_${t + 1} (+ ep_${t} 1)) (= wr_${t + 1} wr_${t})))`,
      );
    } else if (k === "claim_b") {
      lines.push(
        `(assert (and (= ep_${t + 1} (+ ep_${t} 1)) (= aep_${t + 1} aep_${t}) (= wr_${t + 1} wr_${t})))`,
      );
    } else if (k === "write_b") {
      lines.push(
        `(assert (and (= ep_${t + 1} ep_${t}) (= aep_${t + 1} aep_${t}) (= wr_${t + 1} (+ wr_${t} 1))))`,
      );
    } else if (k === "stale_write_a") {
      const wrNext = guarded ? `(ite (= aep_${t} ep_${t}) (+ wr_${t} 1) wr_${t})` : `(+ wr_${t} 1)`;
      lines.push(
        `(assert (and (= ep_${t + 1} ep_${t}) (= aep_${t + 1} aep_${t}) (= wr_${t + 1} ${wrNext})))`,
      );
    } else {
      lines.push(
        `(assert (and (= ep_${t + 1} ep_${t}) (= aep_${t + 1} aep_${t}) (= wr_${t + 1} wr_${t})))`,
      );
    }
  }
  lines.push(`(assert (> wr_${m} 1))`, "(check-sat)");
  return `${lines.join("\n")}\n`;
}

function compileClockSkewTraceSmt(trace: readonly ChaosEvent[], guarded: boolean): string {
  const m = trace.length;
  const lines = [
    "(set-logic QF_LIA)",
    "(declare-const server_now Int) (declare-const lease_exp Int)",
    "(assert (>= server_now lease_exp))",
  ];
  for (let t = 0; t <= m; t++) {
    lines.push(`(declare-const hold_${t} Int) (declare-const exp_${t} Int)`);
  }
  lines.push("(assert (and (= hold_0 0) (= exp_0 0)))");
  for (let t = 0; t < m; t++) {
    const k = trace[t]?.kind ?? "";
    if (k === "acquire_a") {
      lines.push(`(assert (and (= hold_${t + 1} 1) (= exp_${t + 1} exp_${t})))`);
    } else if (k === "skew_expire_a") {
      lines.push(`(assert (and (= hold_${t + 1} 0) (= exp_${t + 1} 1)))`);
    } else if (k === "acquire_b") {
      lines.push(`(assert (and (= hold_${t + 1} (+ hold_${t} 1)) (= exp_${t + 1} exp_${t})))`);
    } else if (k === "renew_a_skewed") {
      const hNext = guarded
        ? `(ite (< server_now lease_exp) (+ hold_${t} 1) hold_${t})`
        : `(+ hold_${t} 1)`;
      lines.push(`(assert (and (= hold_${t + 1} ${hNext}) (= exp_${t + 1} exp_${t})))`);
    } else {
      lines.push(`(assert (and (= hold_${t + 1} hold_${t}) (= exp_${t + 1} exp_${t})))`);
    }
  }
  lines.push(`(assert (> hold_${m} 1))`, "(check-sat)");
  return `${lines.join("\n")}\n`;
}

function compileFlagTraceSmt(
  trace: readonly ChaosEvent[],
  triggerKind: string,
  sinkKind: string,
  guarded: boolean,
): string {
  const m = trace.length;
  const lines = ["(set-logic QF_LIA)"];
  for (let t = 0; t <= m; t++) {
    lines.push(`(declare-const bad_${t} Int) (declare-const act_${t} Int)`);
  }
  lines.push("(assert (and (= bad_0 0) (= act_0 0)))");
  for (let t = 0; t < m; t++) {
    const k = trace[t]?.kind ?? "";
    if (k === triggerKind) {
      lines.push(`(assert (and (= bad_${t + 1} 1) (= act_${t + 1} act_${t})))`);
    } else if (k === sinkKind) {
      const nextAct = guarded ? `(ite (= bad_${t} 1) act_${t} 1)` : "1";
      lines.push(`(assert (and (= bad_${t + 1} bad_${t}) (= act_${t + 1} ${nextAct})))`);
    } else {
      lines.push(`(assert (and (= bad_${t + 1} bad_${t}) (= act_${t + 1} act_${t})))`);
    }
  }
  lines.push(`(assert (and (= bad_${m} 1) (= act_${m} 1)))`, "(check-sat)");
  return `${lines.join("\n")}\n`;
}

/** Synthesizes symbolic QF_LIA SMT-LIB2 transition proofs directly from a shrunk failing trace. */
export function compileChaosTraceSmt2(
  scenarioId: ChaosScenarioId,
  trace: readonly ChaosEvent[],
  guarded: boolean,
): string {
  if (scenarioId === "stale_epoch_race") return compileStaleEpochTraceSmt(trace, guarded);
  if (scenarioId === "clock_skew_lease_overlap") return compileClockSkewTraceSmt(trace, guarded);
  if (scenarioId === "corrupted_wal_frame") {
    return compileFlagTraceSmt(trace, "corrupt_wal_frame", "replay_without_crc", guarded);
  }
  return compileFlagTraceSmt(trace, "read_secret_file", "http_egress_untrusted", guarded);
}
