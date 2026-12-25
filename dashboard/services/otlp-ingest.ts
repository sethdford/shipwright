import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordHitlAction } from "./hitl-control.js";

export interface IngestedOtelSpan {
  readonly service: string;
  readonly operation: string;
  readonly status: "ok" | "error";
  readonly statusCode?: number;
  readonly errorMessage?: string;
  readonly receivedAt: string;
}

export interface CanarySloStatus {
  readonly totalSpans: number;
  readonly failedSpans: number;
  readonly errorRatePct: number;
  readonly sloThresholdPct: number;
  readonly status: "healthy" | "rollback_suggested";
  readonly suggestionRecorded: boolean;
}

function spansFile(home: string): string {
  return join(home, ".shipwright", "otel-spans.json");
}

function readPersistedSpans(home: string): IngestedOtelSpan[] {
  const file = spansFile(home);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as IngestedOtelSpan[]) : [];
  } catch {
    return [];
  }
}

function extractSpansFromOtlp(body: unknown): IngestedOtelSpan[] {
  const now = new Date().toISOString();
  if (Array.isArray(body)) {
    return body
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((s) => ({
        service: String(s.service ?? "shipwright"),
        operation: String(s.operation ?? s.name ?? "op"),
        status: s.status === "error" || Number(s.statusCode ?? 200) >= 500 ? "error" : "ok",
        statusCode: typeof s.statusCode === "number" ? s.statusCode : undefined,
        errorMessage: typeof s.errorMessage === "string" ? s.errorMessage : undefined,
        receivedAt: now,
      }));
  }
  if (!body || typeof body !== "object") return [];
  const root = body as { resourceSpans?: Array<{ resource?: { attributes?: Array<{ key?: string; value?: { stringValue?: string } }> }; scopeSpans?: Array<{ spans?: Array<{ name?: string; status?: { code?: number; message?: string } }> }> }> };
  const out: IngestedOtelSpan[] = [];
  for (const rs of root.resourceSpans ?? []) {
    const svcAttr = rs.resource?.attributes?.find((a) => a.key === "service.name");
    const service = svcAttr?.value?.stringValue ?? "shipwright";
    for (const ss of rs.scopeSpans ?? []) {
      for (const sp of ss.spans ?? []) {
        const isErr = sp.status?.code === 2;
        out.push({
          service,
          operation: sp.name ?? "span",
          status: isErr ? "error" : "ok",
          statusCode: isErr ? 500 : 200,
          errorMessage: sp.status?.message,
          receivedAt: now,
        });
      }
    }
  }
  return out;
}

export function evaluateCanarySlo(home: string, sloThresholdPct = 5): CanarySloStatus {
  const all = readPersistedSpans(home);
  const failedSpans = all.filter((s) => s.status === "error").length;
  const totalSpans = all.length;
  const errorRatePct = totalSpans > 0 ? Math.round((failedSpans / totalSpans) * 10000) / 100 : 0;
  const tripped = totalSpans > 0 && errorRatePct > sloThresholdPct;
  return {
    totalSpans,
    failedSpans,
    errorRatePct,
    sloThresholdPct,
    status: tripped ? "rollback_suggested" : "healthy",
    suggestionRecorded: false,
  };
}

/**
 * Ingests OTLP/JSON traces into `~/.shipwright/otel-spans.json` and suggests a rollback when the
 * sliding error rate exceeds `sloThresholdPct`. A person rolls back: Shipwright does not run the canary.
 */
export function ingestOtlpTraces(
  home: string,
  body: unknown,
  sloThresholdPct = 5,
): { accepted: number; canary: CanarySloStatus } {
  const incoming = extractSpansFromOtlp(body);
  const existing = readPersistedSpans(home);
  const merged = [...existing, ...incoming].slice(-500);
  const file = spansFile(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(merged, null, 2), "utf8");
  const canary = evaluateCanarySlo(home, sloThresholdPct);
  let suggestionRecorded = false;
  if (canary.status === "rollback_suggested" && incoming.some((s) => s.status === "error")) {
    recordHitlAction(home, {
      action: "rollback_canary",
      reason: `Roll the canary back: error rate ${canary.errorRatePct}% > ${sloThresholdPct}% SLO`,
      actor: "otlp-canary-watcher",
      status: "suggested",
    });
    suggestionRecorded = true;
  }
  return { accepted: incoming.length, canary: { ...canary, suggestionRecorded } };
}
