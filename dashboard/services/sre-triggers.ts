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
  readonly remediationQueued?: boolean;
  readonly receivedAt: string;
}

function incidentsPath(home: string): string {
  return join(home, ".shipwright", "sre-incidents.json");
}

function remediationQueuePath(home: string): string {
  return join(home, ".shipwright", "sre-remediation-queue.json");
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

function enqueueSreRemediation(home: string, record: SreTriggerRecord): boolean {
  if (record.severity !== "P0" && record.severity !== "P1") return false;
  const qPath = remediationQueuePath(home);
  let queue: Array<{ idempotencyKey: string; incidentId: string; service: string; title: string; severity: string; queuedAt: string }> = [];
  if (existsSync(qPath)) {
    try {
      const parsed = JSON.parse(readFileSync(qPath, "utf8"));
      if (Array.isArray(parsed)) queue = parsed;
    } catch {
      queue = [];
    }
  }
  if (queue.some((item) => item.idempotencyKey === record.idempotencyKey)) return true;
  queue.unshift({
    idempotencyKey: record.idempotencyKey,
    incidentId: record.id,
    service: record.service,
    title: record.title,
    severity: record.severity,
    queuedAt: record.receivedAt,
  });
  mkdirSync(dirname(qPath), { recursive: true });
  writeFileSync(qPath, `${JSON.stringify(queue.slice(0, 100), null, 2)}\n`);
  return true;
}

export function triggerSreIncident(home: string, raw: unknown): SreTriggerRecord {
  const base = buildTriggerRecord(raw);
  const remediationQueued = enqueueSreRemediation(home, base);
  const record: SreTriggerRecord = { ...base, remediationQueued };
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
