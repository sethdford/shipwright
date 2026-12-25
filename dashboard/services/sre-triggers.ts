import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordHitlAction } from "./hitl-control.js";

export interface SreTriggerRecord {
  readonly id: string;
  readonly source: "otlp_slo" | "pagerduty" | "github_ci" | "cve_advisory" | "webhook";
  readonly severity: "P0" | "P1" | "P2";
  readonly service: string;
  readonly title: string;
  /** What a person could do first. Shipwright does not do it. */
  readonly mitigationAction: string;
  readonly idempotencyKey: string;
  readonly status: "open" | "monitoring";
  /** The issue that asks Shipwright for the fix, or why there is none. */
  readonly fix: string;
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

function buildTriggerRecord(raw: unknown): Omit<SreTriggerRecord, "fix"> {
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
    status: mitigationAction === "monitor" ? "monitoring" : "open",
    receivedAt: new Date().toISOString(),
  };
}

/** Runs `shipwright a2a task …`, which files a task as an issue for the daemon (ADR-0071). */
export type RunTask = (argv: readonly string[]) => Promise<string>;

/** The same incident has the same task id, so it is filed once. */
async function askForFix(record: Omit<SreTriggerRecord, "fix">, runTask: RunTask | null): Promise<string> {
  if (record.severity === "P2") return "none: P2 is only watched";
  if (!runTask) return "none: SHIPWRIGHT_SRE_ISSUES is off";
  const text = [
    `${record.title} (${record.service})`,
    `A ${record.source} alert of severity ${record.severity} came in at ${record.receivedAt}.`,
    "Find the cause in this repository and fix it, with a test that fails without the fix.",
  ].join("\n\n");
  const id = record.idempotencyKey.replaceAll(":", "-");
  try {
    const answer = JSON.parse(await runTask(["accept", `--id=${id}`, `--text=${text}`])) as {
      result?: { state: string; artifacts: { name: string; data: { number?: number } }[] };
      error?: { message: string };
    };
    if (!answer.result) return `none: ${answer.error?.message ?? "refused"}`;
    const { state, artifacts } = answer.result;
    return `issue #${artifacts.find((a) => a.name === "issue")?.data.number} (${state})`;
  } catch (error) {
    return `none: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export async function triggerSreIncident(home: string, raw: unknown, runTask: RunTask | null = null): Promise<SreTriggerRecord> {
  const base = buildTriggerRecord(raw);
  const record: SreTriggerRecord = { ...base, fix: await askForFix(base, runTask) };
  const next = [record, ...listSreIncidents(home)].slice(0, 100);
  const file = incidentsPath(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  if (record.mitigationAction === "rollback_canary" || record.mitigationAction === "pause_pool") {
    recordHitlAction(home, {
      action: record.mitigationAction === "rollback_canary" ? "rollback_canary" : "kill_switch",
      reason: `${record.severity} incident: ${record.title}`,
      actor: "shipwright-sre",
      status: "suggested",
    });
  }
  return record;
}
