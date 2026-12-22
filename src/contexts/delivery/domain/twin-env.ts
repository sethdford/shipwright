import { wordFor } from "../../../shared/kernel/text";
/**
 * Ephemeral Production-Twin Sandboxes & Chaos Replay Evaluator.
 * Pure domain (F1 — zero I/O). Models declarative multi-service twins
 * (HTTP SaaS mocks, webhook sinks, optional Postgres twin), chaos fault rules,
 * deterministic traffic replay, and SLO verification.
 */

export interface TwinRouteSpec {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly status: number;
  readonly bodyJson: Record<string, unknown>;
}

export interface TwinServiceSpec {
  readonly name: string;
  readonly kind: "http-saas" | "webhook-sink" | "postgres-twin";
  readonly routes: readonly TwinRouteSpec[];
}

export interface ChaosFaultRule {
  readonly targetPath: string;
  readonly fault: "latency" | "http-503";
  readonly rate: number;
  readonly latencyMs?: number;
}

export interface ReplayRequestSpec {
  readonly id: string;
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly expectStatus: number;
  readonly allowFaultRecovery?: boolean;
}

export interface TwinSloPolicy {
  readonly maxErrorRatePct: number;
  readonly maxP95LatencyMs: number;
}

export interface TwinManifest {
  readonly schema: 1;
  readonly name: string;
  readonly services: readonly TwinServiceSpec[];
  readonly faults: readonly ChaosFaultRule[];
  readonly replay: readonly ReplayRequestSpec[];
  readonly slo: TwinSloPolicy;
}

export interface ReplayOutcome {
  readonly id: string;
  readonly path: string;
  readonly status: number;
  readonly latencyMs: number;
  readonly faultInjected: boolean;
  readonly passed: boolean;
}

export interface TwinVerificationReport {
  readonly manifestName: string;
  readonly totalRequests: number;
  readonly passedRequests: number;
  readonly errorRatePct: number;
  readonly p95LatencyMs: number;
  readonly chaosFaultsInjected: number;
  readonly sloPassed: boolean;
  readonly postgresReachable?: boolean;
  readonly outcomes: readonly ReplayOutcome[];
}

export interface TwinCliArgs {
  readonly subcommand: "plan" | "verify" | "chaos" | "help";
  readonly manifestPath?: string;
  readonly chaosRate?: number;
  readonly json: boolean;
}

export const DEFAULT_TWIN_MANIFEST: TwinManifest = {
  schema: 1,
  name: "shipwright-default-twin",
  services: [
    {
      name: "github-api-twin",
      kind: "http-saas",
      routes: [
        {
          method: "GET",
          path: "/api/v3/health",
          status: 200,
          bodyJson: { ok: true, service: "github-twin" },
        },
        {
          method: "GET",
          path: "/api/v3/repos/demo/issues",
          status: 200,
          bodyJson: { issues: [{ number: 1, state: "open" }] },
        },
        {
          method: "POST",
          path: "/api/v3/repos/demo/pulls",
          status: 201,
          bodyJson: { number: 42, merged: false },
        },
      ],
    },
    {
      name: "webhook-sink-twin",
      kind: "webhook-sink",
      routes: [
        { method: "POST", path: "/webhooks/ci", status: 202, bodyJson: { accepted: true } },
        {
          method: "GET",
          path: "/webhooks/status",
          status: 200,
          bodyJson: { queued: 0, healthy: true },
        },
      ],
    },
  ],
  faults: [],
  replay: [
    { id: "r1", method: "GET", path: "/api/v3/health", expectStatus: 200 },
    { id: "r2", method: "GET", path: "/api/v3/repos/demo/issues", expectStatus: 200 },
    { id: "r3", method: "POST", path: "/api/v3/repos/demo/pulls", expectStatus: 201 },
    { id: "r4", method: "POST", path: "/webhooks/ci", expectStatus: 202, allowFaultRecovery: true },
    { id: "r5", method: "GET", path: "/webhooks/status", expectStatus: 200 },
  ],
  slo: { maxErrorRatePct: 20, maxP95LatencyMs: 500 },
};

export function parseTwinArgs(args: readonly string[]): TwinCliArgs {
  const first = args[0] ?? "help";
  const subcommand: TwinCliArgs["subcommand"] =
    first === "plan" || first === "verify" || first === "chaos" ? first : "help";
  let manifestPath: string | undefined;
  let chaosRate: number | undefined;
  const json = args.includes("--json");
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--manifest" && args[i + 1]) manifestPath = args[++i];
    else if (args[i] === "--chaos-rate" && args[i + 1]) {
      const v = Number(args[++i]);
      if (Number.isFinite(v) && v >= 0 && v <= 1) chaosRate = v;
    }
  }
  return { subcommand, manifestPath, chaosRate, json };
}

export function validateTwinManifest(manifest: TwinManifest): {
  readonly ok: boolean;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  if (!manifest.name.trim()) errors.push("manifest.name is required");
  if (manifest.services.length === 0) errors.push("at least one twin service is required");
  if (manifest.replay.length === 0) errors.push("at least one replay request is required");
  if (manifest.slo.maxErrorRatePct < 0 || manifest.slo.maxErrorRatePct > 100) {
    errors.push("slo.maxErrorRatePct must be in [0, 100]");
  }
  if (manifest.slo.maxP95LatencyMs <= 0) errors.push("slo.maxP95LatencyMs must be > 0");
  return { ok: errors.length === 0, errors };
}

const SLOW_WEBHOOK: Omit<ChaosFaultRule, "rate"> = {
  targetPath: "/webhooks/ci",
  fault: "latency",
  latencyMs: 25,
};

/**
 * Adds faults to a manifest. `rate` is the share of the requests to a route that get its fault, so
 * the replay runs often enough for that share: at 0.25 four times, with one fault on each route.
 */
export function applyChaosPreset(
  manifest: TwinManifest,
  rate = 0.25,
  faults: readonly Omit<ChaosFaultRule, "rate">[] = [SLOW_WEBHOOK],
): TwinManifest {
  const clamped = Math.min(1, Math.max(0, rate));
  const rounds = clamped === 0 ? 1 : Math.min(20, Math.ceil(1 / clamped));
  const replay = Array.from({ length: rounds }, (_, round) =>
    manifest.replay.map((step) =>
      round === 0 ? step : { ...step, id: `${step.id}.${round + 1}` },
    ),
  ).flat();
  const added = faults.map((fault) => ({ ...fault, rate: clamped }));
  return { ...manifest, faults: [...manifest.faults, ...added], replay };
}

/** Whether the nth request to a route gets a fault. The first one does, then as often as `rate`. */
export function isFaulty(rate: number, nth: number): boolean {
  return Math.ceil(nth * rate) > Math.ceil((nth - 1) * rate);
}

export function evaluateReplayOutcomes(
  manifest: TwinManifest,
  outcomes: readonly ReplayOutcome[],
  postgresReachable?: boolean,
): TwinVerificationReport {
  const total = outcomes.length;
  const passed = outcomes.filter((o) => o.passed).length;
  const errorRatePct = total === 0 ? 0 : Math.round(((total - passed) / total) * 10000) / 100;
  const sortedLat = outcomes.map((o) => o.latencyMs).sort((a, b) => a - b);
  const p95Idx = Math.min(
    sortedLat.length - 1,
    Math.max(0, Math.ceil(sortedLat.length * 0.95) - 1),
  );
  const p95LatencyMs = Math.round((sortedLat[p95Idx] ?? 0) * 100) / 100;
  const chaosFaultsInjected = outcomes.filter((o) => o.faultInjected).length;
  const sloPassed =
    total > 0 &&
    errorRatePct <= manifest.slo.maxErrorRatePct &&
    p95LatencyMs <= manifest.slo.maxP95LatencyMs;
  return {
    manifestName: manifest.name,
    totalRequests: total,
    passedRequests: passed,
    errorRatePct,
    p95LatencyMs,
    chaosFaultsInjected,
    sloPassed,
    ...(postgresReachable !== undefined ? { postgresReachable } : {}),
    outcomes,
  };
}

export function renderTwinReport(report: TwinVerificationReport): string {
  const verdict = report.sloPassed ? "PASSED" : "FAILED";
  const pg =
    report.postgresReachable !== undefined
      ? `, postgres=${wordFor(report.postgresReachable, "up", "down")}`
      : "";
  const lines = [
    `shipwright twin [${report.manifestName}]: ${verdict} (${report.passedRequests}/${report.totalRequests} passed, err=${report.errorRatePct}%, p95=${report.p95LatencyMs}ms, faults=${report.chaosFaultsInjected}${pg})`,
  ];
  for (const o of report.outcomes) {
    const icon = o.passed ? "✓" : "✗";
    const fault = o.faultInjected ? " [chaos]" : "";
    lines.push(`  ${icon} ${o.id} ${o.path} -> HTTP ${o.status} (${o.latencyMs}ms)${fault}`);
  }
  return lines.join("\n");
}

export function renderTwinHelp(): string {
  return [
    "shipwright twin — Ephemeral Production-Twin Sandbox & Chaos Replay",
    "",
    "USAGE",
    "  shipwright twin plan <--manifest <file.json> | --demo> [--json]",
    "  shipwright twin verify <--manifest <file.json> | --demo> [--json]",
    "  shipwright twin chaos <--manifest <file.json> | --demo> [--chaos-rate <0..1>] [--json]",
  ].join("\n");
}
