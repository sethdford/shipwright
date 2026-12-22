import { byCodeUnit } from "../../../shared/kernel/order";

/**
 * Shipwright v7.0 Pillar 4 — Differential Production-Traffic Shadow Twin & Runtime Invariant Miner.
 * Pure domain logic (F1: zero I/O). Mines behavioral invariants from recorded traffic traces
 * and diffs candidate responses against baseline responses to prove zero unintended regressions.
 */

export interface ShadowTraceEntry {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly expectedStatus?: number;
  readonly latencyMs?: number;
  readonly responseBody?: string;
}

export interface MinedInvariant {
  readonly endpoint: string;
  readonly method: string;
  readonly path: string;
  readonly allowedStatuses: readonly number[];
  readonly jsonKeys: readonly string[];
  readonly p99LatencyMs: number;
  readonly errorRatePct: number;
  readonly sampleCount: number;
}

export interface ShadowResponse {
  readonly status: number;
  readonly body: string;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface ShadowReplayPair {
  readonly trace: ShadowTraceEntry;
  readonly baseline: ShadowResponse;
  readonly candidate: ShadowResponse;
}

export type ShadowDriftKind =
  "status_mismatch" | "schema_drift" | "body_mismatch" | "latency_regression" | "transport_error";

export interface ShadowDrift {
  readonly traceId: string;
  readonly path: string;
  readonly kind: ShadowDriftKind;
  readonly allowed: boolean;
  readonly baseline: string;
  readonly candidate: string;
  readonly detail: string;
}

export interface ShadowCompareOptions {
  readonly minEquivalencePct?: number;
  readonly maxLatencyRatio?: number;
  readonly allowedPaths?: readonly string[];
}

export interface ShadowReplayReport {
  readonly schema: 1;
  readonly passed: boolean;
  readonly totalReplayed: number;
  readonly equivalentCount: number;
  readonly equivalencePct: number;
  readonly unexpectedDrifts: number;
  readonly allowedDrifts: number;
  readonly drifts: readonly ShadowDrift[];
  readonly digest: string;
}

function fnv1aHex(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Extracts sorted top-level and 1-level nested JSON keys for structural schema comparison. */
export function extractJsonShape(raw: string): readonly string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const keys: string[] = [];
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      keys.push(k);
      if (v && typeof v === "object" && !Array.isArray(v)) {
        for (const nk of Object.keys(v as Record<string, unknown>)) {
          keys.push(`${k}.${nk}`);
        }
      }
    }
    return keys.sort(byCodeUnit);
  } catch {
    return [];
  }
}

function computeP99(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.99) - 1);
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

function buildGroupInvariant(
  method: string,
  path: string,
  items: readonly ShadowTraceEntry[],
): MinedInvariant {
  const statuses = new Set<number>();
  const keySets: ReadonlySet<string>[] = [];
  const latencies: number[] = [];
  let errors = 0;
  for (const item of items) {
    if (typeof item.expectedStatus === "number") {
      statuses.add(item.expectedStatus);
      if (item.expectedStatus >= 500) errors++;
    }
    if (typeof item.latencyMs === "number") latencies.push(item.latencyMs);
    if (item.responseBody) {
      const shape = extractJsonShape(item.responseBody);
      if (shape.length > 0) keySets.push(new Set(shape));
    }
  }
  const commonKeys =
    keySets.length > 0
      ? [...(keySets[0] ?? [])].filter((k) => keySets.every((s) => s.has(k))).sort(byCodeUnit)
      : [];
  const errorRatePct = Math.round((errors / Math.max(1, items.length)) * 10000) / 100;
  return {
    endpoint: `${method} ${path}`,
    method,
    path,
    allowedStatuses: [...statuses].sort((a, b) => a - b),
    jsonKeys: commonKeys,
    p99LatencyMs: computeP99(latencies),
    errorRatePct,
    sampleCount: items.length,
  };
}

/** Mines runtime behavioral invariants per (method, path) from recorded traces. */
export function mineRuntimeInvariants(
  traces: readonly ShadowTraceEntry[],
): readonly MinedInvariant[] {
  const groups = new Map<string, { method: string; path: string; items: ShadowTraceEntry[] }>();
  for (const t of traces) {
    const method = t.method.toUpperCase();
    const key = `${method} ${t.path}`;
    const existing = groups.get(key);
    if (existing) existing.items.push(t);
    else groups.set(key, { method, path: t.path, items: [t] });
  }
  return [...groups.values()]
    .map((g) => buildGroupInvariant(g.method, g.path, g.items))
    .sort((a, b) => a.endpoint.localeCompare(b.endpoint));
}

function isPathAllowed(path: string, allowedPaths: readonly string[]): boolean {
  return allowedPaths.some((prefix) => path === prefix || path.startsWith(prefix));
}

function checkLatencyDrift(
  pair: ShadowReplayPair,
  allowed: boolean,
  maxRatio: number,
  drifts: ShadowDrift[],
): void {
  if (pair.candidate.latencyMs <= Math.max(10, pair.baseline.latencyMs) * maxRatio) return;
  drifts.push({
    traceId: pair.trace.id,
    path: pair.trace.path,
    kind: "latency_regression",
    allowed,
    baseline: `${pair.baseline.latencyMs}ms`,
    candidate: `${pair.candidate.latencyMs}ms`,
    detail: `Candidate latency exceeded ${maxRatio}x baseline ceiling`,
  });
}

function checkBodyAndLatency(
  pair: ShadowReplayPair,
  allowed: boolean,
  maxRatio: number,
  drifts: ShadowDrift[],
): void {
  const { trace, baseline, candidate } = pair;
  const baseShape = extractJsonShape(baseline.body).join(",");
  const candShape = extractJsonShape(candidate.body).join(",");
  if (baseShape !== candShape) {
    drifts.push({
      traceId: trace.id,
      path: trace.path,
      kind: "schema_drift",
      allowed,
      baseline: baseShape || "<non-json>",
      candidate: candShape || "<non-json>",
      detail: `JSON response schema diverged on ${trace.path}`,
    });
  } else if (baseline.body.trim() !== candidate.body.trim()) {
    drifts.push({
      traceId: trace.id,
      path: trace.path,
      kind: "body_mismatch",
      allowed,
      baseline: fnv1aHex(baseline.body.trim()),
      candidate: fnv1aHex(candidate.body.trim()),
      detail: `Response payload digest changed on ${trace.path}`,
    });
  }
  checkLatencyDrift(pair, allowed, maxRatio, drifts);
}

/** Compares a single baseline vs. candidate response pair for behavioral regressions. */
export function compareShadowPair(
  pair: ShadowReplayPair,
  opts: ShadowCompareOptions = {},
): readonly ShadowDrift[] {
  const { trace, baseline, candidate } = pair;
  const allowed = isPathAllowed(trace.path, opts.allowedPaths ?? []);
  const maxRatio = opts.maxLatencyRatio ?? 2.5;
  const drifts: ShadowDrift[] = [];
  if (baseline.error || candidate.error) {
    drifts.push({
      traceId: trace.id,
      path: trace.path,
      kind: "transport_error",
      allowed,
      baseline: baseline.error ?? "ok",
      candidate: candidate.error ?? "ok",
      detail: `Transport error on ${trace.method} ${trace.path}`,
    });
    return drifts;
  }
  if (baseline.status !== candidate.status) {
    drifts.push({
      traceId: trace.id,
      path: trace.path,
      kind: "status_mismatch",
      allowed,
      baseline: String(baseline.status),
      candidate: String(candidate.status),
      detail: `HTTP status changed ${baseline.status} -> ${candidate.status}`,
    });
  }
  checkBodyAndLatency(pair, allowed, maxRatio, drifts);
  return drifts;
}

/** Evaluates a full differential shadow replay suite and returns a deterministic report. */
export function evaluateShadowReplay(
  pairs: readonly ShadowReplayPair[],
  opts: ShadowCompareOptions = {},
): ShadowReplayReport {
  const minEq = opts.minEquivalencePct ?? 100;
  const allDrifts: ShadowDrift[] = [];
  let equivalentCount = 0;

  for (const pair of pairs) {
    const pairDrifts = compareShadowPair(pair, opts);
    const hasUnexpected = pairDrifts.some((d) => !d.allowed);
    if (!hasUnexpected) equivalentCount++;
    allDrifts.push(...pairDrifts);
  }
  const totalReplayed = pairs.length;
  const equivalencePct =
    totalReplayed === 0 ? 0 : Math.round((equivalentCount / totalReplayed) * 10000) / 100;
  const unexpectedDrifts = allDrifts.filter((d) => !d.allowed).length;
  const allowedDrifts = allDrifts.filter((d) => d.allowed).length;
  const passed = totalReplayed > 0 && unexpectedDrifts === 0 && equivalencePct >= minEq;
  const driftKeys = allDrifts.map((d) => `${d.traceId}:${d.kind}`).join("|");
  const digest = fnv1aHex(`${totalReplayed}:${equivalentCount}:${unexpectedDrifts}:${driftKeys}`);
  return {
    schema: 1,
    passed,
    totalReplayed,
    equivalentCount,
    equivalencePct,
    unexpectedDrifts,
    allowedDrifts,
    drifts: allDrifts,
    digest,
  };
}
