/**
 * OpenTelemetry observability domain (`shipwright otel`: metrics, OTLP traces, dashboard, report).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */
import { type RunEvent, totalSpend } from "../../../shared/kernel/run-history";
import { countRuns, summarizeRuns } from "../../../shared/kernel/run-summary";

export type OtelEventRow = RunEvent;

export interface OtelMetricsSnapshot {
  readonly pipelinesTotal: number;
  readonly pipelinesCompleted: number;
  readonly pipelinesFailed: number;
  readonly activePipelines: number;
  readonly waitingPipelines: number;
  readonly costTotalUsd: number;
  readonly queueDepth: number;
  readonly eventCount: number;
}

export function renderOtelHelp(): string {
  return [
    "shipwright otel — OpenTelemetry metrics, traces, webhooks, and Grafana dashboards",
    "",
    "USAGE:",
    "  shipwright otel <command> [options]",
    "",
    "COMMANDS:",
    "  metrics [text|json]   Export Prometheus or JSON pipeline metrics",
    "  trace                 Export OTLP resourceSpans JSON trace payload",
    "  export                Push OTLP metrics/traces to OTEL_EXPORTER_OTLP_ENDPOINT",
    "  webhook send          Send metrics summary to OTEL_WEBHOOK_URL",
    "  dashboard             Generate Grafana dashboard JSON definition",
    "  report                Show Observability Health Report",
    "  help                  Show this help message",
  ].join("\n");
}

export function computeOtelMetrics(
  events: readonly OtelEventRow[],
  queueDepth = 0,
): OtelMetricsSnapshot {
  const runs = countRuns(summarizeRuns(events));
  return {
    pipelinesTotal: runs.total,
    pipelinesCompleted: runs.succeeded,
    pipelinesFailed: runs.failed,
    activePipelines: runs.active,
    waitingPipelines: runs.waiting,
    costTotalUsd: Math.round(totalSpend(events) * 100) / 100,
    queueDepth,
    eventCount: events.length,
  };
}

export function renderPrometheusMetrics(m: OtelMetricsSnapshot): string {
  return [
    "# HELP shipwright_pipelines_total Total pipeline runs observed",
    "# TYPE shipwright_pipelines_total counter",
    `shipwright_pipelines_total ${m.pipelinesTotal}`,
    "# HELP shipwright_active_pipelines Currently active pipelines",
    "# TYPE shipwright_active_pipelines gauge",
    `shipwright_active_pipelines ${m.activePipelines}`,
    "# HELP shipwright_waiting_pipelines Pipelines that wait for a person to approve a stage",
    "# TYPE shipwright_waiting_pipelines gauge",
    `shipwright_waiting_pipelines ${m.waitingPipelines}`,
    "# HELP shipwright_cost_total_usd Total pipeline spend in USD",
    "# TYPE shipwright_cost_total_usd counter",
    `shipwright_cost_total_usd ${m.costTotalUsd}`,
    "# HELP shipwright_queue_depth Queued issues awaiting dispatch",
    "# TYPE shipwright_queue_depth gauge",
    `shipwright_queue_depth ${m.queueDepth}`,
  ].join("\n");
}

export function buildMetricsJson(m: OtelMetricsSnapshot, nowIso: string) {
  return {
    service: "shipwright",
    timestamp: nowIso,
    metrics: {
      pipelines_total: { type: "counter", value: m.pipelinesTotal },
      pipelines_completed: { type: "counter", value: m.pipelinesCompleted },
      pipelines_failed: { type: "counter", value: m.pipelinesFailed },
      active_pipelines: { type: "gauge", value: m.activePipelines },
      waiting_pipelines: { type: "gauge", value: m.waitingPipelines },
      cost_total_usd: { type: "counter", value: m.costTotalUsd },
      queue_depth: { type: "gauge", value: m.queueDepth },
    },
  };
}

export function buildOtlpTracePayload(events: readonly OtelEventRow[], version: string) {
  const spans = events.slice(-50).map((ev, idx) => ({
    traceId: `000000000000000000000000${String(idx + 1).padStart(8, "0")}`,
    spanId: String(idx + 1).padStart(16, "0"),
    name: ev.type ?? "shipwright.event",
    kind: 1,
    attributes: [
      { key: "shipwright.stage", value: { stringValue: ev.stage ?? "pipeline" } },
      ...(ev.issue !== undefined
        ? [{ key: "shipwright.issue", value: { stringValue: String(ev.issue) } }]
        : []),
    ],
    status: { code: ev.type === "pipeline_failed" || ev.result === "failure" ? 2 : 1 },
  }));
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "shipwright" } },
            { key: "service.version", value: { stringValue: version } },
          ],
        },
        scopeSpans: [{ scope: { name: "shipwright.otel", version }, spans }],
      },
    ],
  };
}

export function buildGrafanaDashboardJson() {
  return {
    dashboard: {
      title: "Shipwright Autonomous Factory Observability",
      tags: ["shipwright", "otel", "dora"],
      schemaVersion: 38,
      panels: [
        {
          id: 1,
          title: "Pipelines Total",
          type: "stat",
          targets: [{ expr: "shipwright_pipelines_total" }],
        },
        {
          id: 2,
          title: "Active Pipelines",
          type: "gauge",
          targets: [{ expr: "shipwright_active_pipelines" }],
        },
        {
          id: 3,
          title: "Cost Total (USD)",
          type: "stat",
          targets: [{ expr: "shipwright_cost_total_usd" }],
        },
        {
          id: 4,
          title: "Queue Depth",
          type: "timeseries",
          targets: [{ expr: "shipwright_queue_depth" }],
        },
      ],
    },
  };
}

export function renderOtelReport(m: OtelMetricsSnapshot): string {
  const recs: string[] = [];
  if (m.eventCount === 0) recs.push("Run a pipeline or daemon cycle to populate telemetry events.");
  if (m.pipelinesFailed > 0)
    recs.push("Inspect failed runs with `shipwright otel-compile` to generate holdouts.");
  if (recs.length === 0) recs.push("All observed pipelines are healthy; OTLP export ready.");
  return [
    "Shipwright Observability Health Report",
    "",
    "Events:",
    `  Total recorded:      ${m.eventCount}`,
    "",
    "Pipeline Metrics:",
    `  Pipelines total:     ${m.pipelinesTotal}`,
    `  Active pipelines:    ${m.activePipelines}`,
    `  Waiting for you:     ${m.waitingPipelines}`,
    `  Completed / Failed:  ${m.pipelinesCompleted} / ${m.pipelinesFailed}`,
    `  Total cost (USD):    $${m.costTotalUsd.toFixed(2)}`,
    `  Queue depth:         ${m.queueDepth}`,
    "",
    "Recommendations:",
    ...recs.map((r) => `  - ${r}`),
  ].join("\n");
}
