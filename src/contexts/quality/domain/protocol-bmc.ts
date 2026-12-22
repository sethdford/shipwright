/**
 * Shipwright v17.0 Pillar 1 (ADR-0042): Pure F1 Bounded Temporal Model Checker (BMC)
 * for Distributed Protocols, Leases, and Sagas compiled to Z3 QF_LIA SMT-LIB2.
 *
 * Unrolls a state-machine transition system over horizon k = 0..steps, adds frame
 * axioms for unchanged variables, and checks:
 *  - Safety □P: (assert (not (and P_0 ... P_k))) -> UNSAT proves invariant holds for all traces <= k.
 *  - On SAT, emits concrete per-step counterexample traces from Z3's model.
 */

export interface ProtocolVariable {
  readonly name: string;
  readonly initial: number;
}

export interface ProtocolTransition {
  readonly name: string;
  readonly guardSmt: string;
  readonly updates: Readonly<Record<string, string>>;
}

export interface ProtocolSpec {
  readonly name: string;
  readonly steps: number;
  readonly variables: readonly ProtocolVariable[];
  readonly transitions: readonly ProtocolTransition[];
  readonly safetyInvariantSmt: string;
}

export interface CounterexampleStep {
  readonly step: number;
  readonly state: Readonly<Record<string, number>>;
}

export interface ProtocolCompilationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly smt2: string;
  readonly steps: number;
  readonly variableCount: number;
  readonly transitionCount: number;
}

const IDENT_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;

function substStep(expr: string, varNames: readonly string[], step: number): string {
  let out = expr;
  for (const name of varNames) {
    out = out.replaceAll(`{{${name}}}`, `${name}_${step}`);
  }
  return out;
}

export function validateProtocolSpec(spec: ProtocolSpec): readonly string[] {
  const errors: string[] = [];
  if (!spec.name?.trim()) errors.push("Protocol name must be non-empty.");
  if (!Number.isInteger(spec.steps) || spec.steps < 1 || spec.steps > 20) {
    errors.push("steps must be an integer between 1 and 20.");
  }
  if (!Array.isArray(spec.variables) || spec.variables.length === 0) {
    errors.push("Protocol must declare at least one state variable.");
  }
  const seen = new Set<string>();
  for (const v of spec.variables ?? []) {
    if (!IDENT_RE.test(v.name)) errors.push(`Invalid variable identifier '${v.name}'.`);
    if (seen.has(v.name)) errors.push(`Duplicate variable '${v.name}'.`);
    seen.add(v.name);
    if (!Number.isInteger(v.initial)) errors.push(`Variable '${v.name}' initial must be integer.`);
  }
  if (!Array.isArray(spec.transitions) || spec.transitions.length === 0) {
    errors.push("Protocol must declare at least one transition.");
  }
  if (!spec.safetyInvariantSmt?.trim()) errors.push("safetyInvariantSmt must be non-empty.");
  return errors;
}

function compileTransitionAtStep(
  tr: ProtocolTransition,
  varNames: readonly string[],
  step: number,
): string {
  const parts: string[] = [substStep(tr.guardSmt, varNames, step)];
  for (const v of varNames) {
    const upd = tr.updates[v];
    if (upd !== undefined) {
      parts.push(`(= ${v}_${step + 1} ${substStep(upd, varNames, step)})`);
    } else {
      parts.push(`(= ${v}_${step + 1} ${v}_${step})`);
    }
  }
  return `(and ${parts.join(" ")})`;
}

function buildBmcLines(spec: ProtocolSpec, includeModel: boolean): readonly string[] {
  const varNames = spec.variables.map((v) => v.name);
  const lines: string[] = ["(set-logic QF_LIA)"];
  for (let t = 0; t <= spec.steps; t++) {
    for (const v of varNames) lines.push(`(declare-const ${v}_${t} Int)`);
  }
  for (const v of spec.variables) {
    const lit = v.initial < 0 ? `(- ${Math.abs(v.initial)})` : String(v.initial);
    lines.push(`(assert (= ${v.name}_0 ${lit}))`);
  }
  for (let t = 0; t < spec.steps; t++) {
    const stepDisj = spec.transitions.map((tr) => compileTransitionAtStep(tr, varNames, t));
    const stutter = `(and ${varNames.map((v) => `(= ${v}_${t + 1} ${v}_${t})`).join(" ")})`;
    lines.push(`(assert (or ${stepDisj.join(" ")} ${stutter}))`);
  }
  const invAll: string[] = [];
  for (let t = 0; t <= spec.steps; t++) {
    invAll.push(substStep(spec.safetyInvariantSmt, varNames, t));
  }
  lines.push(`(assert (not (and ${invAll.join(" ")})))`);
  lines.push("(check-sat)");
  if (includeModel) lines.push("(get-model)");
  return lines;
}

/** Compiles a bounded k-step distributed protocol into Z3 QF_LIA SMT-LIB2. */
export function compileProtocolSafetyBmc(
  spec: ProtocolSpec,
  includeModel = false,
): ProtocolCompilationResult {
  const errors = validateProtocolSpec(spec);
  if (errors.length > 0) {
    return {
      valid: false,
      errors,
      smt2: "",
      steps: spec.steps ?? 0,
      variableCount: spec.variables?.length ?? 0,
      transitionCount: spec.transitions?.length ?? 0,
    };
  }
  const lines = buildBmcLines(spec, includeModel);
  return {
    valid: true,
    errors: [],
    smt2: `${lines.join("\n")}\n`,
    steps: spec.steps,
    variableCount: spec.variables.length,
    transitionCount: spec.transitions.length,
  };
}

/** Extracts concrete per-step integer state trace from Z3 `sat` + `(get-model)` stdout. */
export function parseProtocolCounterexample(
  z3Stdout: string,
  variables: readonly ProtocolVariable[],
  steps: number,
): readonly CounterexampleStep[] {
  const values = new Map<string, number>();
  const defRe = /\(define-fun\s+([a-zA-Z0-9_]+)\s+\(\)\s+Int\s+(?:\(-\s*(\d+)\)|(\d+))\)/g;
  for (const m of z3Stdout.matchAll(defRe)) {
    const key = m[1] ?? "";
    const val = m[2] !== undefined ? -Number(m[2]) : Number(m[3] ?? 0);
    values.set(key, val);
  }
  if (values.size === 0) return [];
  const trace: CounterexampleStep[] = [];
  for (let t = 0; t <= steps; t++) {
    const state: Record<string, number> = {};
    for (const v of variables) {
      const k = `${v.name}_${t}`;
      if (values.has(k)) state[v.name] = values.get(k) ?? 0;
    }
    trace.push({ step: t, state });
  }
  return trace;
}

/** Shipwright's own F10 Lease + FenceToken + IdempotencyKey split-brain safety model. */
export const SHIPWRIGHT_FENCED_LEASE_PROTOCOL: ProtocolSpec = {
  name: "shipwright-f10-fenced-lease",
  steps: 6,
  variables: [
    { name: "lease_epoch", initial: 0 },
    { name: "a_epoch", initial: 0 },
    { name: "b_epoch", initial: 0 },
    { name: "effect_done", initial: 0 },
    { name: "writes_a", initial: 0 },
    { name: "writes_b", initial: 0 },
  ],
  transitions: [
    {
      name: "worker_a_claim",
      guardSmt: "(>= {{lease_epoch}} 0)",
      updates: { lease_epoch: "(+ {{lease_epoch}} 1)", a_epoch: "(+ {{lease_epoch}} 1)" },
    },
    {
      name: "worker_b_claim_after_expiry",
      guardSmt: "(>= {{lease_epoch}} 0)",
      updates: { lease_epoch: "(+ {{lease_epoch}} 1)", b_epoch: "(+ {{lease_epoch}} 1)" },
    },
    {
      name: "worker_a_fenced_side_effect",
      guardSmt: "(and (> {{a_epoch}} 0) (= {{a_epoch}} {{lease_epoch}}) (= {{effect_done}} 0))",
      updates: { effect_done: "1", writes_a: "(+ {{writes_a}} 1)" },
    },
    {
      name: "worker_b_fenced_side_effect",
      guardSmt: "(and (> {{b_epoch}} 0) (= {{b_epoch}} {{lease_epoch}}) (= {{effect_done}} 0))",
      updates: { effect_done: "1", writes_b: "(+ {{writes_b}} 1)" },
    },
  ],
  safetyInvariantSmt: "(<= (+ {{writes_a}} {{writes_b}}) 1)",
};

/** Adversarial mutant missing the idempotency & epoch fence check — MUST fail with counterexample. */
export const BROKEN_UNFENCED_LEASE_PROTOCOL: ProtocolSpec = {
  ...SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
  name: "broken-unfenced-lease",
  transitions: [
    ...SHIPWRIGHT_FENCED_LEASE_PROTOCOL.transitions.slice(0, 2),
    {
      name: "worker_a_unfenced_write",
      guardSmt: "(> {{a_epoch}} 0)",
      updates: { writes_a: "(+ {{writes_a}} 1)" },
    },
    {
      name: "worker_b_unfenced_write",
      guardSmt: "(> {{b_epoch}} 0)",
      updates: { writes_b: "(+ {{writes_b}} 1)" },
    },
  ],
};

/** Distributed Order/Payment/Inventory Saga protocol proving atomic commit vs. compensation. */
export const DISTRIBUTED_SAGA_PROTOCOL: ProtocolSpec = {
  name: "distributed-order-saga",
  steps: 6,
  variables: [
    { name: "paid", initial: 0 },
    { name: "reserved", initial: 0 },
    { name: "committed", initial: 0 },
    { name: "compensated", initial: 0 },
  ],
  transitions: [
    {
      name: "charge_payment",
      guardSmt: "(and (= {{paid}} 0) (= {{compensated}} 0) (= {{committed}} 0))",
      updates: { paid: "1" },
    },
    {
      name: "reserve_inventory",
      guardSmt: "(and (= {{paid}} 1) (= {{reserved}} 0) (= {{compensated}} 0))",
      updates: { reserved: "1" },
    },
    {
      name: "commit_order",
      guardSmt: "(and (= {{paid}} 1) (= {{reserved}} 1) (= {{compensated}} 0))",
      updates: { committed: "1" },
    },
    {
      name: "compensate_payment_on_stockout",
      guardSmt: "(and (= {{paid}} 1) (= {{reserved}} 0) (= {{committed}} 0))",
      updates: { paid: "0", compensated: "1" },
    },
  ],
  safetyInvariantSmt:
    "(and (or (= {{committed}} 0) (and (= {{paid}} 1) (= {{reserved}} 1))) (not (and (= {{committed}} 1) (= {{compensated}} 1))))",
};
