import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordHitlAction } from "./hitl-control.js";

export interface SreTriggerRecord {
  readonly id: string;
  readonly source: "otlp_slo" | "pagerduty" | "github_ci" | "cve_advisory" | "webhook";
  readonly severity: "P0" | "P1" | "P2";
  readonly service: string;
  readonly title: string;
  readonly mitigationAction: string;
  readonly idempotencyKey: string;
  readonly status: "mitigated" | "healed" | "monitoring";
  readonly receivedAt: string;
}

function incidentsPath(home: string): string {
  return join(home, ".shipwright", "sre-incidents.json");
}

function hashTag(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function classifySource(obj: Record<string, unknown>): SreTriggerRecord["source"] {
  const s = typeof obj.source === "string" ? obj.source.toLowerCase() : "";
  if (s === "otlp_slo" || s === "pagerduty" || s === "github_ci" || s === "cve_advisory") return s;
  if ("errorRatePct" in obj || "sloThresholdPct" in obj) return "otlp_slo";
  if ("cve" in obj || "cvss" in obj) return "cve_advisory";
  if ("workflow" in obj || "run_id" in obj) return "github_ci";
  if ("incident_key" in obj || "urgency" in obj) return "pagerduty";
  return "webhook";
}

export function listSreIncidents(home: string): SreTriggerRecord[] {
  const file = incidentsPath(home);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as SreTriggerRecord[]) : [];
  } catch {
    return [];
  }
}

function buildTriggerRecord(raw: unknown): SreTriggerRecord {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const source = classifySource(obj);
  const service =
    typeof obj.service === "string" && obj.service.trim() ? obj.service.trim() : "shipwright-core";
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim()
      : `${source} trigger on ${service}`;
  const errPct = Number(obj.errorRatePct ?? 0);
  const severity: SreTriggerRecord["severity"] =
    obj.severity === "P0" || errPct >= 10 || Number(obj.cvss ?? 0) >= 9
      ? "P0"
      : obj.severity === "P1" || source === "otlp_slo" || source === "github_ci"
        ? "P1"
        : "P2";
  const fp = `inc-${hashTag(`${source}:${service}:${title}`)}`;
  const mitigationAction =
    source === "otlp_slo" && errPct > Number(obj.sloThresholdPct ?? 5)
      ? "rollback_canary"
      : source === "cve_advisory"
        ? "quarantine_dependency"
        : severity === "P0"
          ? "pause_pool"
          : "monitor";
  return {
    id: `${fp}-${Date.now().toString(36)}`,
    source,
    severity,
    service,
    title,
    mitigationAction,
    idempotencyKey: `sre:${fp}:${severity}`,
    status: mitigationAction === "monitor" ? "monitoring" : "mitigated",
    receivedAt: new Date().toISOString(),
  };
}

export function triggerSreIncident(home: string, raw: unknown): SreTriggerRecord {
  const record = buildTriggerRecord(raw);
  const next = [record, ...listSreIncidents(home)].slice(0, 100);
  const file = incidentsPath(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  if (record.mitigationAction === "rollback_canary" || record.mitigationAction === "pause_pool") {
    recordHitlAction(home, {
      action: record.mitigationAction === "rollback_canary" ? "rollback_canary" : "kill_switch",
      reason: `Autonomous SRE ${record.mitigationAction}: ${record.title}`,
      actor: "shipwright-sre",
    });
  }
  return record;
}
