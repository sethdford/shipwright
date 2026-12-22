/**
 * Shipwright v18.0 Pillar 4 (ADR-0043): Pure F1 Assume-Guarantee Compositional
 * Multi-Service Verifier.
 *
 * Verifies microservice DAG contracts (latency SLO, inbound/outbound RPS amplification,
 * auth-level monotonicity, and retry-storm multiplicative caps) statically and compiles
 * worst-case linear latency/amplification obligations to Z3 QF_LIA SMT-LIB2.
 */

export interface ServiceAssumes {
  readonly maxInboundRps: number;
  readonly minAuthLevel: number;
}

export interface ServiceGuarantees {
  readonly maxLatencyMs: number;
  readonly retryMultiplier: number;
  readonly maxOutboundRps: number;
  readonly authLevel: number;
}

export interface ServiceContract {
  readonly name: string;
  readonly assumes: ServiceAssumes;
  readonly guarantees: ServiceGuarantees;
}

export interface ServiceEdge {
  readonly from: string;
  readonly to: string;
  readonly callAmplification: number;
}

export interface CompositionTopology {
  readonly name: string;
  readonly endToEndSloMs: number;
  readonly maxRetryStormProduct: number;
  readonly services: readonly ServiceContract[];
  readonly edges: readonly ServiceEdge[];
}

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

function sanitizeSym(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_");
}

function detectCycleAndTopo(
  names: readonly string[],
  adj: ReadonlyMap<string, readonly ServiceEdge[]>,
): { readonly acyclic: boolean; readonly order: readonly string[] } {
  const indeg = new Map<string, number>(names.map((n) => [n, 0]));
  for (const edges of adj.values()) {
    for (const e of edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const queue = names.filter((n) => (indeg.get(n) ?? 0) === 0);
  const order: string[] = [];
  while (queue.length > 0) {
    const u = queue.shift() as string;
    order.push(u);
    for (const e of adj.get(u) ?? []) {
      const next = (indeg.get(e.to) ?? 1) - 1;
      indeg.set(e.to, next);
      if (next === 0) queue.push(e.to);
    }
  }
  return { acyclic: order.length === names.length, order };
}

function checkEdges(
  byName: ReadonlyMap<string, ServiceContract>,
  edges: readonly ServiceEdge[],
): string[] {
  const violations: string[] = [];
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
    if (offeredRps > dst.assumes.maxInboundRps) {
      violations.push(
        `Capacity breach on ${e.from}->${e.to}: offeredRps=${offeredRps} > maxInboundRps=${dst.assumes.maxInboundRps}.`,
      );
    }
  }
  return violations;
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
    const retry = (maxRetry.get(u) ?? 1) * Math.max(1, svc.guarantees.retryMultiplier);
    maxFin.set(u, fin);
    maxRetry.set(u, retry);
    for (const e of adj.get(u) ?? []) {
      if (fin > (maxFin.get(e.to) ?? 0)) maxFin.set(e.to, fin);
      if (retry > (maxRetry.get(e.to) ?? 1)) maxRetry.set(e.to, retry);
    }
  }
  const worstCaseLatencyMs = Math.max(0, ...maxFin.values());
  const maxRetryProduct = Math.max(1, ...maxRetry.values());
  return { worstCaseLatencyMs, maxRetryProduct };
}

function emitEdgeConstraints(
  topology: CompositionTopology,
  byName: ReadonlyMap<string, ServiceContract>,
  lines: string[],
  acyclic: boolean,
): string[] {
  const edgeChecks: string[] = [acyclic ? "true" : "false"];
  for (const e of topology.edges) {
    const src = byName.get(e.from);
    const dst = byName.get(e.to);
    if (!src || !dst) {
      edgeChecks.push("false");
      continue;
    }
    lines.push(`(assert (>= arr_${sanitizeSym(e.to)} fin_${sanitizeSym(e.from)}))`);
    const offered = src.guarantees.maxOutboundRps * e.callAmplification;
    edgeChecks.push(`(>= ${src.guarantees.authLevel} ${dst.assumes.minAuthLevel})`);
    edgeChecks.push(`(<= ${offered} ${dst.assumes.maxInboundRps})`);
  }
  return edgeChecks;
}

/**
 * Compiles worst-case assume-guarantee latency, auth, capacity, and precomputed retry-storm
 * obligations to pure Z3 QF_LIA SMT-LIB2. `unsat` proves NO valid execution violates the contract.
 */
export function compileAssumeGuaranteeSmt2(
  topology: CompositionTopology,
  maxRetryProduct: number,
  acyclic: boolean,
): string {
  const byName = new Map(topology.services.map((s) => [s.name, s]));
  const lines: string[] = [
    `(set-logic QF_LIA)`,
    `; Shipwright v18.0 Assume-Guarantee Topology: ${topology.name}`,
  ];
  const incoming = new Set(topology.edges.map((e) => e.to));
  for (const s of topology.services) {
    const id = sanitizeSym(s.name);
    lines.push(
      `(declare-const arr_${id} Int) (declare-const lat_${id} Int) (declare-const fin_${id} Int)`,
    );
    lines.push(`(assert (>= arr_${id} 0))`);
    lines.push(`(assert (and (>= lat_${id} 0) (<= lat_${id} ${s.guarantees.maxLatencyMs})))`);
    lines.push(`(assert (= fin_${id} (+ arr_${id} lat_${id})))`);
    if (!incoming.has(s.name)) lines.push(`(assert (= arr_${id} 0))`);
  }
  const edgeChecks = emitEdgeConstraints(topology, byName, lines, acyclic);
  const sloChecks = topology.services.map(
    (s) => `(<= fin_${sanitizeSym(s.name)} ${topology.endToEndSloMs})`,
  );
  const stormCheck = `(<= ${maxRetryProduct} ${topology.maxRetryStormProduct})`;
  lines.push(
    `(assert (not (and ${[...edgeChecks, ...sloChecks, stormCheck].join(" ")})))`,
    `(check-sat)`,
    `(get-model)`,
  );
  return `${lines.join("\n")}\n`;
}

/** Runs complete assume-guarantee static analysis + SMT-LIB2 compilation on a topology. */
export function analyzeCompositionTopology(topology: CompositionTopology): CompositionAnalysis {
  const byName = new Map(topology.services.map((s) => [s.name, s]));
  const adj = new Map<string, ServiceEdge[]>();
  for (const s of topology.services) adj.set(s.name, []);
  for (const e of topology.edges) adj.get(e.from)?.push(e);
  const { acyclic, order } = detectCycleAndTopo(
    topology.services.map((s) => s.name),
    adj,
  );
  const edgeViolations = checkEdges(byName, topology.edges);
  const { worstCaseLatencyMs, maxRetryProduct } = acyclic
    ? computePathBounds(order, byName, adj)
    : { worstCaseLatencyMs: Number.MAX_SAFE_INTEGER, maxRetryProduct: Number.MAX_SAFE_INTEGER };
  const smt2 = compileAssumeGuaranteeSmt2(topology, maxRetryProduct, acyclic);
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

export const SAFE_PAYMENT_TOPOLOGY: CompositionTopology = {
  name: "safe-payment-mesh",
  endToEndSloMs: 250,
  maxRetryStormProduct: 8,
  services: [
    {
      name: "api_gateway",
      assumes: { maxInboundRps: 2000, minAuthLevel: 1 },
      guarantees: { maxLatencyMs: 30, retryMultiplier: 2, maxOutboundRps: 500, authLevel: 3 },
    },
    {
      name: "auth_service",
      assumes: { maxInboundRps: 1000, minAuthLevel: 2 },
      guarantees: { maxLatencyMs: 40, retryMultiplier: 2, maxOutboundRps: 500, authLevel: 3 },
    },
    {
      name: "ledger_service",
      assumes: { maxInboundRps: 1200, minAuthLevel: 3 },
      guarantees: { maxLatencyMs: 80, retryMultiplier: 2, maxOutboundRps: 400, authLevel: 3 },
    },
    {
      name: "settlement_worker",
      assumes: { maxInboundRps: 800, minAuthLevel: 3 },
      guarantees: { maxLatencyMs: 60, retryMultiplier: 1, maxOutboundRps: 200, authLevel: 3 },
    },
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
    {
      name: "edge_proxy",
      assumes: { maxInboundRps: 1000, minAuthLevel: 1 },
      guarantees: { maxLatencyMs: 20, retryMultiplier: 3, maxOutboundRps: 300, authLevel: 3 },
    },
    {
      name: "order_orchestrator",
      assumes: { maxInboundRps: 1000, minAuthLevel: 2 },
      guarantees: { maxLatencyMs: 40, retryMultiplier: 3, maxOutboundRps: 300, authLevel: 3 },
    },
    {
      name: "billing_ledger",
      assumes: { maxInboundRps: 1000, minAuthLevel: 3 },
      guarantees: { maxLatencyMs: 50, retryMultiplier: 3, maxOutboundRps: 300, authLevel: 3 },
    },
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
    {
      name: "public_webhook",
      assumes: { maxInboundRps: 500, minAuthLevel: 0 },
      guarantees: { maxLatencyMs: 20, retryMultiplier: 1, maxOutboundRps: 100, authLevel: 1 },
    },
    {
      name: "secret_vault",
      assumes: { maxInboundRps: 500, minAuthLevel: 3 },
      guarantees: { maxLatencyMs: 25, retryMultiplier: 1, maxOutboundRps: 50, authLevel: 3 },
    },
  ],
  edges: [{ from: "public_webhook", to: "secret_vault", callAmplification: 1 }],
};
