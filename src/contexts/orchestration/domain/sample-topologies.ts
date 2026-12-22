/** Built-in topologies for `compose demo` and tests: one safe, two that must be refused. */
import type { CompositionTopology, ServiceContract } from "./assume-guarantee";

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
  maxRetryStormProduct: 8,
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
