/**
 * Shipwright v18.0 Pillar 4 (ADR-0043): Pure F1 Assume-Guarantee Compositional
 * Multi-Service Verifier.
 *
 * Verifies microservice DAG contracts (latency SLO, inbound/outbound RPS amplification,
 * auth-level monotonicity, and retry-storm multiplicative caps) statically and compiles
 * worst-case linear latency/amplification obligations to Z3 QF_LIA SMT-LIB2.
 */

import {
  type CompositionTopology,
  type ServiceAssumes,
  type ServiceContract,
  type ServiceEdge,
  type ServiceGuarantees,
  validateCompositionTopology,
} from "./assume-guarantee-validate";

export type {
  CompositionTopology,
  ServiceAssumes,
  ServiceContract,
  ServiceEdge,
  ServiceGuarantees,
};

export interface CompositionAnalysis {
  readonly topologyName: string;
  readonly acyclic: boolean;
  readonly edgeViolations: readonly string[];
  readonly worstCaseLatencyMs: number;
  readonly maxRetryProduct: number;
  readonly sloSatisfied: boolean;
  readonly retryStormSafe: boolean;
  readonly smt2: string;
}

function detectCycleAndTopo(
  names: readonly string[],
  adj: ReadonlyMap<string, readonly ServiceEdge[]>,
): { readonly acyclic: boolean; readonly order: readonly string[] } {
  const unique = [...new Set(names)];
  const known = new Set(unique);
  const indeg = new Map<string, number>(unique.map((n) => [n, 0]));
  for (const edges of adj.values()) {
    for (const e of edges) {
      if (known.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    }
  }
  const queue = unique.filter((n) => (indeg.get(n) ?? 0) === 0);
  const order: string[] = [];
  while (queue.length > 0) {
    const u = queue.shift() as string;
    order.push(u);
    for (const e of adj.get(u) ?? []) {
      if (!known.has(e.to)) continue;
      const next = (indeg.get(e.to) ?? 1) - 1;
      indeg.set(e.to, next);
      if (next === 0) queue.push(e.to);
    }
  }
  return { acyclic: order.length === unique.length, order };
}

function checkEdgesAndFanIn(
  byName: ReadonlyMap<string, ServiceContract>,
  edges: readonly ServiceEdge[],
): { readonly violations: string[]; readonly fanInRps: Map<string, number> } {
  const violations: string[] = [];
  const fanInRps = new Map<string, number>();
  for (const e of edges) {
    const src = byName.get(e.from);
    const dst = byName.get(e.to);
    if (!src || !dst) {
      violations.push(`Edge ${e.from}->${e.to} references unknown service.`);
      continue;
    }
    if (src.guarantees.authLevel < dst.assumes.minAuthLevel) {
      violations.push(
        `Auth downgrade on ${e.from}->${e.to}: guarantees authLevel=${src.guarantees.authLevel} < assumes minAuthLevel=${dst.assumes.minAuthLevel}.`,
      );
    }
    const offeredRps = src.guarantees.maxOutboundRps * e.callAmplification;
    fanInRps.set(e.to, (fanInRps.get(e.to) ?? 0) + offeredRps);
  }
  for (const [dstName, totalRps] of fanInRps) {
    const dst = byName.get(dstName);
    if (dst && totalRps > dst.assumes.maxInboundRps) {
      violations.push(
        `Fan-in capacity breach on '${dstName}': totalOfferedRps=${totalRps} > maxInboundRps=${dst.assumes.maxInboundRps}.`,
      );
    }
  }
  return { violations, fanInRps };
}

function computePathBounds(
  order: readonly string[],
  byName: ReadonlyMap<string, ServiceContract>,
  adj: ReadonlyMap<string, readonly ServiceEdge[]>,
): { readonly worstCaseLatencyMs: number; readonly maxRetryProduct: number } {
  const maxFin = new Map<string, number>();
  const maxRetry = new Map<string, number>();
  for (const u of order) {
    const svc = byName.get(u);
    if (!svc) continue;
    const fin = (maxFin.get(u) ?? 0) + svc.guarantees.maxLatencyMs;
    const retry = (maxRetry.get(u) ?? 1) * svc.guarantees.retryMultiplier;
    maxFin.set(u, fin);
    maxRetry.set(u, retry);
    for (const e of adj.get(u) ?? []) {
      const ampRetry = retry * e.callAmplification;
      if (fin > (maxFin.get(e.to) ?? 0)) maxFin.set(e.to, fin);
      if (ampRetry > (maxRetry.get(e.to) ?? 1)) maxRetry.set(e.to, ampRetry);
    }
  }
  return {
    worstCaseLatencyMs: Math.max(0, ...maxFin.values()),
    maxRetryProduct: Math.max(1, ...maxRetry.values()),
  };
}

function emitEdgeAndFanInSmt(
  topology: CompositionTopology,
  byName: ReadonlyMap<string, ServiceContract>,
  symOf: ReadonlyMap<string, string>,
  fanInRps: ReadonlyMap<string, number>,
  lines: string[],
  acyclic: boolean,
): string[] {
  const checks: string[] = [acyclic ? "true" : "false"];
  const preds = new Map<string, string[]>();
  for (const e of topology.edges) {
    const src = byName.get(e.from);
    const dst = byName.get(e.to);
    const u = symOf.get(e.from);
    const v = symOf.get(e.to);
    if (!src || !dst || !u || !v) {
      checks.push("false");
      continue;
    }
    lines.push(`(assert (>= arr_${v} fin_${u}))`);
    preds.set(v, [...(preds.get(v) ?? []), u]);
    checks.push(
      `(>= ${Math.round(src.guarantees.authLevel)} ${Math.round(dst.assumes.minAuthLevel)})`,
    );
  }
  for (const [dstName, totalRps] of fanInRps) {
    const dst = byName.get(dstName);
    if (dst) checks.push(`(<= ${Math.round(totalRps)} ${Math.round(dst.assumes.maxInboundRps)})`);
  }
  for (const [v, us] of preds) {
    const eqs = us.map((u) => `(= arr_${v} fin_${u})`).join(" ");
    lines.push(us.length === 1 ? `(assert ${eqs})` : `(assert (or ${eqs}))`);
  }
  return checks;
}

/**
 * Compiles worst-case assume-guarantee latency, auth, summed fan-in capacity, and amplified
 * retry-storm obligations to Z3 QF_LIA SMT-LIB2. `unsat` proves NO valid execution breaches the contract.
 */
export function compileAssumeGuaranteeSmt2(
  topology: CompositionTopology,
  maxRetryProduct: number,
  acyclic: boolean,
  fanInRps: ReadonlyMap<string, number> = new Map(),
): string {
  const byName = new Map(topology.services.map((s) => [s.name, s]));
  const symOf = new Map(topology.services.map((s, idx) => [s.name, `s${idx}`]));
  const safeTitle = topology.name.replace(/[\r\n;()]/g, "_").slice(0, 80);
  const lines: string[] = [
    "(set-logic QF_LIA)",
    `; Shipwright v18.1 Assume-Guarantee Topology: ${safeTitle}`,
  ];
  const incoming = new Set(topology.edges.map((e) => e.to));
  for (const s of topology.services) {
    const id = symOf.get(s.name) ?? "s0";
    lines.push(
      `(declare-const arr_${id} Int) (declare-const lat_${id} Int) (declare-const fin_${id} Int)`,
      `(assert (>= arr_${id} 0))`,
      `(assert (and (>= lat_${id} 0) (<= lat_${id} ${Math.round(s.guarantees.maxLatencyMs)})))`,
      `(assert (= fin_${id} (+ arr_${id} lat_${id})))`,
    );
    if (!incoming.has(s.name)) lines.push(`(assert (= arr_${id} 0))`);
  }
  const edgeChecks = emitEdgeAndFanInSmt(topology, byName, symOf, fanInRps, lines, acyclic);
  const sloChecks = topology.services.map(
    (s) => `(<= fin_${symOf.get(s.name) ?? "s0"} ${Math.round(topology.endToEndSloMs)})`,
  );
  const stormCheck = `(<= ${Math.round(maxRetryProduct)} ${Math.round(topology.maxRetryStormProduct)})`;
  lines.push(
    `(assert (not (and ${[...edgeChecks, ...sloChecks, stormCheck].join(" ")})))`,
    "(check-sat)",
  );
  return `${lines.join("\n")}\n`;
}

/** Runs fail-closed schema validation, assume-guarantee static analysis & SMT-LIB2 compilation. */
export function analyzeCompositionTopology(topology: CompositionTopology): CompositionAnalysis {
  const schemaErrors = validateCompositionTopology(topology);
  if (schemaErrors.length > 0) {
    return {
      topologyName: typeof topology?.name === "string" ? topology.name : "invalid",
      acyclic: false,
      edgeViolations: schemaErrors,
      worstCaseLatencyMs: Number.MAX_SAFE_INTEGER,
      maxRetryProduct: Number.MAX_SAFE_INTEGER,
      sloSatisfied: false,
      retryStormSafe: false,
      smt2: "(set-logic QF_LIA)\n(assert true)\n(check-sat)\n",
    };
  }
  const byName = new Map(topology.services.map((s) => [s.name, s]));
  const adj = new Map<string, ServiceEdge[]>();
  for (const s of topology.services) adj.set(s.name, []);
  for (const e of topology.edges) adj.get(e.from)?.push(e);
  const { acyclic, order } = detectCycleAndTopo(
    topology.services.map((s) => s.name),
    adj,
  );
  const { violations: edgeViolations, fanInRps } = checkEdgesAndFanIn(byName, topology.edges);
  const { worstCaseLatencyMs, maxRetryProduct } = acyclic
    ? computePathBounds(order, byName, adj)
    : { worstCaseLatencyMs: Number.MAX_SAFE_INTEGER, maxRetryProduct: Number.MAX_SAFE_INTEGER };
  const smt2 = compileAssumeGuaranteeSmt2(topology, maxRetryProduct, acyclic, fanInRps);
  return {
    topologyName: topology.name,
    acyclic,
    edgeViolations,
    worstCaseLatencyMs,
    maxRetryProduct,
    sloSatisfied: acyclic && worstCaseLatencyMs <= topology.endToEndSloMs,
    retryStormSafe: acyclic && maxRetryProduct <= topology.maxRetryStormProduct,
    smt2,
  };
}

const svc = (
  name: string,
  maxInboundRps: number,
  minAuthLevel: number,
  maxLatencyMs: number,
  retryMultiplier: number,
  maxOutboundRps: number,
  authLevel: number,
): ServiceContract => ({
  name,
  assumes: { maxInboundRps, minAuthLevel },
  guarantees: { maxLatencyMs, retryMultiplier, maxOutboundRps, authLevel },
});

export const SAFE_PAYMENT_TOPOLOGY: CompositionTopology = {
  name: "safe-payment-mesh",
  endToEndSloMs: 250,
  maxRetryStormProduct: 16,
  services: [
    svc("api_gateway", 2000, 1, 30, 2, 500, 3),
    svc("auth_service", 1000, 2, 40, 2, 500, 3),
    svc("ledger_service", 1200, 3, 80, 2, 400, 3),
    svc("settlement_worker", 800, 3, 60, 1, 200, 3),
  ],
  edges: [
    { from: "api_gateway", to: "auth_service", callAmplification: 1 },
    { from: "auth_service", to: "ledger_service", callAmplification: 2 },
    { from: "ledger_service", to: "settlement_worker", callAmplification: 1 },
  ],
};

export const RETRY_STORM_TOPOLOGY: CompositionTopology = {
  name: "retry-storm-mesh",
  endToEndSloMs: 250,
  maxRetryStormProduct: 8,
  services: [
    svc("edge_proxy", 1000, 1, 20, 3, 300, 3),
    svc("order_orchestrator", 1000, 2, 40, 3, 300, 3),
    svc("billing_ledger", 1000, 3, 50, 3, 300, 3),
  ],
  edges: [
    { from: "edge_proxy", to: "order_orchestrator", callAmplification: 1 },
    { from: "order_orchestrator", to: "billing_ledger", callAmplification: 1 },
  ],
};

export const AUTH_DOWNGRADE_TOPOLOGY: CompositionTopology = {
  name: "auth-downgrade-mesh",
  endToEndSloMs: 200,
  maxRetryStormProduct: 4,
  services: [
    svc("public_webhook", 500, 0, 20, 1, 100, 1),
    svc("secret_vault", 500, 3, 25, 1, 50, 3),
  ],
  edges: [{ from: "public_webhook", to: "secret_vault", callAmplification: 1 }],
};
