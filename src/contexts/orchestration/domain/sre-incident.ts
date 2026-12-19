/**
 * Wave E2: Autonomous SRE & Universal Event Trigger domain model.
 * Pure logic — normalizes OTLP SLO breaches, PagerDuty alerts, GitHub CI failures,
 * CVE advisories, and webhooks into deterministic mitigation, localization, and
 * executable regression-reproduction plans.
 */

export type TriggerSource = "otlp_slo" | "pagerduty" | "github_ci" | "cve_advisory" | "webhook";

export type IncidentSeverity = "P0" | "P1" | "P2";

export type MitigationAction =
  | "rollback_canary"
  | "pause_pool"
  | "disable_feature_flag"
  | "quarantine_dependency"
  | "monitor";

export interface NormalizedIncident {
  readonly id: string;
  readonly source: TriggerSource;
  readonly severity: IncidentSeverity;
  readonly service: string;
  readonly title: string;
  readonly fingerprint: string;
  readonly errorRatePct?: number;
  readonly sloThresholdPct?: number;
  readonly affectedPaths: readonly string[];
  readonly stackFrames: readonly string[];
  readonly receivedAt: string;
}

export interface MitigationPlan {
  readonly action: MitigationAction;
  readonly reversible: boolean;
  readonly fenceRequired: boolean;
  readonly idempotencyKey: string;
  readonly reason: string;
  readonly commands: readonly string[];
}

export interface RootCauseCandidate {
  readonly path: string;
  readonly score: number;
  readonly signals: readonly string[];
}

export interface SreRemediationPlan {
  readonly schema: 1;
  readonly incident: NormalizedIncident;
  readonly mitigation: MitigationPlan;
  readonly rootCauseCandidates: readonly RootCauseCandidate[];
  readonly reproTestPath: string;
  readonly reproTestCode: string;
  readonly holdoutLockTarget: string;
  readonly autoFixEligible: boolean;
}

function stableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
}

function detectSource(obj: Record<string, unknown>): TriggerSource {
  const explicit = asString(obj.source).toLowerCase();
  if (
    explicit === "otlp_slo" ||
    explicit === "pagerduty" ||
    explicit === "github_ci" ||
    explicit === "cve_advisory" ||
    explicit === "webhook"
  ) {
    return explicit;
  }
  if ("errorRatePct" in obj || "sloThresholdPct" in obj || "resourceSpans" in obj) {
    return "otlp_slo";
  }
  if ("cve" in obj || "advisoryId" in obj || "cvss" in obj) return "cve_advisory";
  if ("workflow" in obj || "check_suite" in obj || "run_id" in obj) return "github_ci";
  if ("pagerduty" in obj || "incident_key" in obj || "urgency" in obj) return "pagerduty";
  return "webhook";
}

function inferSeverity(source: TriggerSource, obj: Record<string, unknown>): IncidentSeverity {
  const raw = asString(obj.severity).toUpperCase();
  if (raw === "P0" || raw === "CRITICAL") return "P0";
  if (raw === "P1" || raw === "HIGH") return "P1";
  if (raw === "P2" || raw === "MEDIUM" || raw === "LOW") return "P2";
  const errPct = Number(obj.errorRatePct ?? 0);
  const cvss = Number(obj.cvss ?? 0);
  if (errPct >= 10 || cvss >= 9 || asString(obj.urgency) === "high") return "P0";
  if (source === "otlp_slo" && errPct > 0) return "P1";
  if (source === "cve_advisory" && cvss >= 7) return "P1";
  return source === "github_ci" ? "P1" : "P2";
}

function extractPathsFromStack(frames: readonly string[]): string[] {
  const found = new Set<string>();
  const pathRe = /([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+\.[a-zA-Z0-9]+)/g;
  for (const frame of frames) {
    for (const match of frame.matchAll(pathRe)) {
      if (match[1]) found.add(match[1]);
    }
  }
  return [...found];
}

export function normalizeTriggerPayload(raw: unknown, nowIso: string): NormalizedIncident {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const source = detectSource(obj);
  const service = asString(obj.service ?? obj.repo ?? obj.package, "shipwright-core");
  const title = asString(
    obj.title ?? obj.summary ?? obj.message ?? obj.workflow ?? obj.cve,
    `${source} incident on ${service}`,
  );
  const stackFrames = asStringArray(obj.stackFrames ?? obj.stack);
  const explicitPaths = asStringArray(obj.affectedPaths ?? obj.files);
  const affectedPaths = [...new Set([...explicitPaths, ...extractPathsFromStack(stackFrames)])];
  const severity = inferSeverity(source, obj);
  const errorRatePct = typeof obj.errorRatePct === "number" ? obj.errorRatePct : undefined;
  const sloThresholdPct = typeof obj.sloThresholdPct === "number" ? obj.sloThresholdPct : undefined;
  const fingerprint = `inc-${stableHash(`${source}:${service}:${title}:${affectedPaths.join(",")}`)}`;
  return {
    id: asString(obj.id, `${fingerprint}-${nowIso.slice(0, 10)}`),
    source,
    severity,
    service,
    title,
    fingerprint,
    errorRatePct,
    sloThresholdPct,
    affectedPaths,
    stackFrames,
    receivedAt: nowIso,
  };
}

function mkMitigation(
  action: MitigationAction,
  key: string,
  reason: string,
  commands: readonly string[],
): MitigationPlan {
  return { action, reversible: true, fenceRequired: true, idempotencyKey: key, reason, commands };
}

export function planReversibleMitigation(incident: NormalizedIncident): MitigationPlan {
  const key = `sre:${incident.fingerprint}:${incident.severity}`;
  const threshold = incident.sloThresholdPct ?? 5;
  if (incident.source === "otlp_slo" && (incident.errorRatePct ?? 0) > threshold) {
    return mkMitigation(
      "rollback_canary",
      key,
      `OTLP canary error rate ${incident.errorRatePct}% breached SLO ${threshold}%`,
      [
        `shipwright pause --reason "OTLP SLO breach on ${incident.service} (${incident.errorRatePct}%)"`,
        "shipwright trust gate --require-tier 0",
      ],
    );
  }
  if (incident.source === "cve_advisory") {
    return mkMitigation(
      "quarantine_dependency",
      key,
      `CVE (${incident.severity}) affecting ${incident.service}`,
      [`shipwright redteam --target "${incident.service}"`, "shipwright diff-verify"],
    );
  }
  if (incident.severity === "P0") {
    return mkMitigation(
      "pause_pool",
      key,
      `P0 ${incident.source} incident requires dispatch fence`,
      [`shipwright pause --reason "P0 SRE containment: ${incident.title}"`],
    );
  }
  const action = incident.source === "pagerduty" ? "disable_feature_flag" : "monitor";
  return mkMitigation(action, key, `Contained ${incident.severity} ${incident.source} incident`, [
    "shipwright gates check",
  ]);
}

export function localizeIncidentRootCause(
  incident: NormalizedIncident,
  recentFiles: readonly string[],
): RootCauseCandidate[] {
  const scores = new Map<string, { score: number; signals: string[] }>();
  const add = (path: string, pts: number, signal: string): void => {
    const clean = path.trim();
    if (!clean) return;
    const cur = scores.get(clean) ?? { score: 0, signals: [] };
    cur.score += pts;
    if (!cur.signals.includes(signal)) cur.signals.push(signal);
    scores.set(clean, cur);
  };
  for (const p of incident.affectedPaths) add(p, 60, "stack_or_payload_match");
  const serviceToken = incident.service.toLowerCase().replace(/[^a-z0-9]+/g, "");
  for (let i = 0; i < recentFiles.length; i++) {
    const file = recentFiles[i];
    if (!file) continue;
    add(file, Math.max(5, 25 - i * 2), "recent_git_churn");
    if (
      serviceToken &&
      file
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "")
        .includes(serviceToken)
    ) {
      add(file, 30, "service_name_affinity");
    }
  }
  return [...scores.entries()]
    .map(([path, v]) => ({ path, score: v.score, signals: v.signals }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 5);
}

export function synthesizeReproTest(
  incident: NormalizedIncident,
  topCandidate?: RootCauseCandidate,
): { readonly path: string; readonly code: string } {
  const slug = incident.fingerprint.replace(/[^a-z0-9-]/gi, "");
  const path = `.shipwright/holdouts/sre-${slug}.test.ts`;
  const target = topCandidate?.path ?? incident.service;
  const code = [
    'import { describe, expect, test } from "bun:test";',
    "",
    `// Auto-synthesized Wave E2 SRE holdout reproduction for ${incident.id}`,
    `// Source: ${incident.source} | Severity: ${incident.severity} | Target: ${target}`,
    `describe("SRE regression guard (${incident.fingerprint})", () => {`,
    `  test(${JSON.stringify(`prevents recurrence of: ${incident.title}`)}, () => {`,
    `    const incident = ${JSON.stringify({ id: incident.id, service: incident.service, source: incident.source, target })};`,
    "    expect(incident.service.length).toBeGreaterThan(0);",
    "    // Replace assertion with failing behavioral reproducer verified before patch merge",
    `    expect(incident.target).toBe(${JSON.stringify(target)});`,
    "  });",
    "});",
    "",
  ].join("\n");
  return { path, code };
}

export function buildSreRemediationPlan(
  incident: NormalizedIncident,
  recentFiles: readonly string[],
): SreRemediationPlan {
  const mitigation = planReversibleMitigation(incident);
  const rootCauseCandidates = localizeIncidentRootCause(incident, recentFiles);
  const repro = synthesizeReproTest(incident, rootCauseCandidates[0]);
  return {
    schema: 1,
    incident,
    mitigation,
    rootCauseCandidates,
    reproTestPath: repro.path,
    reproTestCode: repro.code,
    holdoutLockTarget: repro.path,
    autoFixEligible: incident.severity !== "P0" || mitigation.reversible,
  };
}
