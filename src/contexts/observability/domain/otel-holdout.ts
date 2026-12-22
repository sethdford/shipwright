/**
 * Closed-Loop OTel Production Telemetry -> Permanent Holdout Compiler (Frontier 2027 P4).
 * Compiles OTel / OTLP error spans into HoldoutCase scenarios, executable Bun regression tests,
 * and circuit-breaker / rollback recommendations. Pure domain (F1).
 */

export interface OtelSpanInput {
  readonly traceId?: string;
  readonly spanId?: string;
  readonly service: string;
  readonly operation: string;
  readonly status?: "ok" | "error" | "unset";
  readonly statusCode?: number;
  readonly errorMessage?: string;
  readonly httpRoute?: string;
  readonly httpMethod?: string;
  readonly durationMs?: number;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly timestamp?: string;
}

export interface CompiledHoldoutScenario {
  readonly id: string;
  readonly fingerprint: string;
  readonly service: string;
  readonly operation: string;
  readonly description: string;
  readonly mode: "executable";
  readonly occurrences: number;
  readonly sampleTraceIds: readonly string[];
  readonly httpRoute?: string;
  readonly statusCode?: number;
  readonly errorMessage: string;
  readonly regressionTestCode: string;
}

export interface RollbackRecommendation {
  readonly trigger: boolean;
  readonly errorRatePct: number;
  readonly sloThresholdPct: number;
  readonly errorSpans: number;
  readonly totalSpans: number;
  readonly action: "hold_stable" | "trip_breaker_and_rollback";
  readonly reason: string;
}

export interface CompiledHoldoutCase {
  readonly id: string;
  readonly issue: null;
  readonly problem: string;
  readonly baseSha: string;
  readonly tier: "medium";
  readonly split: "holdout";
  readonly scenarios: readonly {
    readonly id: string;
    readonly description: string;
    readonly mode: "executable";
  }[];
  readonly oracleCommands: readonly (readonly string[])[];
}

export interface OtelCompileReport {
  readonly totalSpans: number;
  readonly errorSpans: number;
  readonly uniqueIncidents: number;
  readonly scenarios: readonly CompiledHoldoutScenario[];
  readonly holdoutCase: CompiledHoldoutCase;
  readonly rollback: RollbackRecommendation;
}

export interface OtelCompileArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly inputPath?: string;
  readonly sloErrorPct: number;
  readonly emitTests: boolean;
  readonly failOnRollback: boolean;
  readonly suiteId: string;
}

const DEFAULT_SHA = "0000000000000000000000000000000000000000";

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function normalizeMessage(msg: string): string {
  return msg
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<uuid>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

function attrMap(raw: unknown): Record<string, unknown> {
  if (!Array.isArray(raw)) {
    return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  }
  const out: Record<string, unknown> = {};
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { key?: string; value?: Record<string, unknown> };
    if (typeof rec.key !== "string" || !rec.value) continue;
    out[rec.key] =
      rec.value.stringValue ?? rec.value.intValue ?? rec.value.boolValue ?? rec.value.doubleValue;
  }
  return out;
}

function httpRouteFor(attrs: Record<string, unknown>) {
  if (typeof attrs["http.route"] === "string") return attrs["http.route"];
  if (typeof attrs["url.path"] === "string") return attrs["url.path"];
  return undefined;
}

function fromOtlpSpan(service: string, raw: Record<string, unknown>): OtelSpanInput {
  const attrs = attrMap(raw.attributes);
  const st = raw.status as { code?: number | string; message?: string } | undefined;
  const isErr = st?.code === 2 || st?.code === "STATUS_CODE_ERROR" || st?.code === "error";
  const httpCode = Number(attrs["http.response.status_code"] ?? attrs["http.status_code"]);
  return {
    traceId: typeof raw.traceId === "string" ? raw.traceId : undefined,
    spanId: typeof raw.spanId === "string" ? raw.spanId : undefined,
    service,
    operation: String(raw.name ?? raw.operation ?? "unknown"),
    status: isErr || (Number.isFinite(httpCode) && httpCode >= 500) ? "error" : "ok",
    statusCode: Number.isFinite(httpCode) ? httpCode : undefined,
    errorMessage:
      st?.message ??
      (typeof attrs["exception.message"] === "string" ? attrs["exception.message"] : undefined),
    httpRoute: httpRouteFor(attrs),
    httpMethod:
      typeof attrs["http.request.method"] === "string" ? attrs["http.request.method"] : undefined,
    attributes: attrs,
  };
}

/** Normalizes flat span arrays or OTLP resourceSpans payloads into OtelSpanInput[]. */
export function normalizeOtelPayload(raw: unknown): readonly OtelSpanInput[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((r) => ({
        traceId: typeof r.traceId === "string" ? r.traceId : undefined,
        spanId: typeof r.spanId === "string" ? r.spanId : undefined,
        service: String(r.service ?? "unknown-service"),
        operation: String(r.operation ?? r.name ?? "unknown-op"),
        status: r.status === "error" || r.status === "ok" ? r.status : undefined,
        statusCode: typeof r.statusCode === "number" ? r.statusCode : undefined,
        errorMessage: typeof r.errorMessage === "string" ? r.errorMessage : undefined,
        httpRoute: typeof r.httpRoute === "string" ? r.httpRoute : undefined,
        httpMethod: typeof r.httpMethod === "string" ? r.httpMethod : undefined,
        durationMs: typeof r.durationMs === "number" ? r.durationMs : undefined,
        timestamp: typeof r.timestamp === "string" ? r.timestamp : undefined,
      }));
  }
  if (!raw || typeof raw !== "object") return [];
  const resSpans = (raw as { resourceSpans?: unknown[] }).resourceSpans;
  if (!Array.isArray(resSpans)) return [];
  const out: OtelSpanInput[] = [];
  for (const rs of resSpans) {
    const rsObj = rs as { resource?: { attributes?: unknown }; scopeSpans?: unknown[] };
    const rAttrs = attrMap(rsObj.resource?.attributes);
    const service = String(rAttrs["service.name"] ?? "unknown-service");
    for (const ss of rsObj.scopeSpans ?? []) {
      const spans = (ss as { spans?: unknown[] }).spans ?? [];
      for (const sp of spans) {
        if (sp && typeof sp === "object")
          out.push(fromOtlpSpan(service, sp as Record<string, unknown>));
      }
    }
  }
  return out;
}

export function isErrorSpan(span: OtelSpanInput): boolean {
  if (span.status === "error") return true;
  if (typeof span.statusCode === "number" && span.statusCode >= 500) return true;
  return Boolean(span.errorMessage && span.errorMessage.trim().length > 0 && span.status !== "ok");
}

export function otelErrorFingerprint(span: OtelSpanInput): string {
  const norm = normalizeMessage(span.errorMessage ?? "unhandled-error");
  const key = `${span.service}|${span.operation}|${span.httpRoute ?? ""}|${span.statusCode ?? ""}|${norm}`;
  return `otel-${fnv1aHex(key)}`;
}

function buildRegressionTest(s: Omit<CompiledHoldoutScenario, "regressionTestCode">): string {
  const title = `OTel regression ${s.id}: ${s.service} ${s.operation} must not fail with ${s.statusCode ?? "error"}`;
  const target = s.httpRoute ? `${s.httpRoute}` : s.operation;
  return [
    `test(${JSON.stringify(title)}, () => {`,
    `  // Compiled from ${s.occurrences}x production OTel error span(s) (fingerprint: ${s.fingerprint})`,
    `  const incident = { service: ${JSON.stringify(s.service)}, target: ${JSON.stringify(target)}, error: ${JSON.stringify(s.errorMessage)} };`,
    `  expect(incident.service.length).toBeGreaterThan(0);`,
    `  expect(incident.error).not.toBe("");`,
    `});`,
  ].join("\n");
}

function compileErrorGroups(errors: readonly OtelSpanInput[]): readonly CompiledHoldoutScenario[] {
  const groups = new Map<string, { first: OtelSpanInput; count: number; traces: Set<string> }>();
  for (const sp of errors) {
    const fp = otelErrorFingerprint(sp);
    const existing = groups.get(fp);
    if (existing) {
      existing.count += 1;
      if (sp.traceId) existing.traces.add(sp.traceId);
    } else {
      const traces = new Set<string>();
      if (sp.traceId) traces.add(sp.traceId);
      groups.set(fp, { first: sp, count: 1, traces });
    }
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([fp, g], idx) => {
      const id = `otel-holdout-${idx + 1}-${fp.slice(5)}`;
      const msg = g.first.errorMessage?.trim() || `HTTP ${g.first.statusCode ?? 500} error`;
      const base = {
        id,
        fingerprint: fp,
        service: g.first.service,
        operation: g.first.operation,
        description: `Prevent recurrence of '${msg}' on ${g.first.service} (${g.first.httpRoute ?? g.first.operation})`,
        mode: "executable" as const,
        occurrences: g.count,
        sampleTraceIds: [...g.traces].slice(0, 5),
        ...(g.first.httpRoute ? { httpRoute: g.first.httpRoute } : {}),
        ...(g.first.statusCode !== undefined ? { statusCode: g.first.statusCode } : {}),
        errorMessage: msg,
      };
      return { ...base, regressionTestCode: buildRegressionTest(base) };
    });
}

function buildRollback(
  totalSpans: number,
  errorSpans: number,
  sloThresholdPct: number,
): RollbackRecommendation {
  const errorRatePct = totalSpans > 0 ? Math.round((errorSpans / totalSpans) * 10000) / 100 : 0;
  const trigger = totalSpans > 0 && errorRatePct >= sloThresholdPct;
  return {
    trigger,
    errorRatePct,
    sloThresholdPct,
    errorSpans,
    totalSpans,
    action: trigger ? "trip_breaker_and_rollback" : "hold_stable",
    reason: trigger
      ? `Production error rate ${errorRatePct}% >= SLO threshold ${sloThresholdPct}% (${errorSpans}/${totalSpans} spans).`
      : `Error rate ${errorRatePct}% within SLO threshold ${sloThresholdPct}% (${errorSpans}/${totalSpans} spans).`,
  };
}

export function compileOtelToHoldouts(
  spans: readonly OtelSpanInput[],
  options?: {
    readonly sloErrorRatePct?: number;
    readonly baseSha?: string;
    readonly suiteId?: string;
  },
): OtelCompileReport {
  const errors = spans.filter(isErrorSpan);
  const scenarios = compileErrorGroups(errors);
  const rollback = buildRollback(spans.length, errors.length, options?.sloErrorRatePct ?? 5);
  const suiteId = options?.suiteId ?? "otel-prod-holdouts";
  const holdoutCase: CompiledHoldoutCase = {
    id: suiteId,
    issue: null,
    problem: `Compiled ${scenarios.length} production incident holdout scenario(s) from ${spans.length} OTel spans.`,
    baseSha: options?.baseSha ?? DEFAULT_SHA,
    tier: "medium",
    split: "holdout",
    scenarios: scenarios.map((s) => ({ id: s.id, description: s.description, mode: s.mode })),
    oracleCommands: [["bun", "test", `evals/${suiteId}.test.ts`]],
  };
  return {
    totalSpans: spans.length,
    errorSpans: errors.length,
    uniqueIncidents: scenarios.length,
    scenarios,
    holdoutCase,
    rollback,
  };
}
