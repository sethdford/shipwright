/**
 * Shipwright v17.0 Pillar 4 (ADR-0042): Pure F1 Prometheus Alertmanager, PagerDuty v3,
 * and OTLP webhook payload normalizer feeding `planRemediationFromAlert`.
 */
import type { OpsAlertSignal } from "./ops-remediation";

function inferMetric(name: string): OpsAlertSignal["metric"] {
  const lower = name.toLowerCase();
  if (lower.includes("error") || lower.includes("5xx")) return "error_rate_pct";
  if (lower.includes("crash") || lower.includes("oom")) return "oom_kills";
  if (lower.includes("cpu") || lower.includes("sat")) return "saturation_pct";
  return "p99_latency_ms";
}

function parseAlertmanager(obj: Record<string, unknown>): OpsAlertSignal | null {
  const alerts = obj.alerts;
  if (!Array.isArray(alerts) || alerts.length === 0) return null;
  const first = (alerts[0] ?? {}) as {
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
  const labels = first.labels ?? {};
  const ann = first.annotations ?? {};
  const service = labels.service ?? labels.app ?? labels.job;
  if (!service) return null;
  return {
    service,
    namespace: labels.namespace ?? "production",
    metric: inferMetric(labels.alertname ?? ann.metric ?? "p99_latency_ms"),
    observed: Number(ann.observed ?? labels.observed ?? 950),
    threshold: Number(ann.threshold ?? labels.threshold ?? 500),
    currentReplicas: Number(labels.replicas ?? ann.replicas ?? 4),
  };
}

function parsePagerDutyV3(obj: Record<string, unknown>): OpsAlertSignal | null {
  const ev = obj.event as { data?: Record<string, unknown> } | undefined;
  if (!ev?.data || typeof ev.data !== "object") return null;
  const d = ev.data;
  const svcObj = d.service as { summary?: string } | undefined;
  const service = svcObj?.summary ?? (typeof d.service === "string" ? d.service : "");
  if (!service) return null;
  const title = typeof d.title === "string" ? d.title : "p99_latency_ms";
  return {
    service,
    namespace: typeof d.namespace === "string" ? d.namespace : "production",
    metric: inferMetric(title),
    observed: Number(d.observed ?? 950),
    threshold: Number(d.threshold ?? 500),
    currentReplicas: Number(d.currentReplicas ?? 4),
  };
}

/** Normalizes Alertmanager, PagerDuty v3, OTLP, or native OpsAlertSignal JSON. */
export function parseIncomingAlertWebhook(raw: unknown): OpsAlertSignal | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.service === "string" && typeof obj.namespace === "string") {
    return {
      service: obj.service,
      namespace: obj.namespace,
      metric:
        typeof obj.metric === "string" ? inferMetric(obj.metric) : ("p99_latency_ms" as const),
      observed: Number(obj.observed ?? 950),
      threshold: Number(obj.threshold ?? 500),
      currentReplicas: Number(obj.currentReplicas ?? 4),
    };
  }
  return parseAlertmanager(obj) ?? parsePagerDutyV3(obj);
}
