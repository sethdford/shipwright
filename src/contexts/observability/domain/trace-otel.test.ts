import { describe, expect, test } from "bun:test";
import { type RunEvent, toRunEvent } from "../../../shared/kernel/run-history";
import {
  buildGrafanaDashboardJson,
  buildMetricsJson,
  buildOtlpTracePayload,
  computeOtelMetrics,
  renderOtelReport,
  renderPrometheusMetrics,
} from "./otel";
import {
  filterEventsForIssue,
  renderTraceList,
  renderTraceShow,
  summarizeTraceRuns,
} from "./trace";

const log = (...lines: Record<string, unknown>[]): RunEvent[] =>
  lines.map((line) => toRunEvent(line)).filter((event) => event !== null);

describe("trace domain", () => {
  test("filters issue events and renders full lifecycle trace", () => {
    const events = log(
      {
        ts: "2026-01-15T10:00:00Z",
        type: "pipeline_start",
        issue: 42,
        job_id: "job-1",
        stage: "intake",
      },
      {
        ts: "2026-01-15T10:30:00Z",
        type: "pipeline_complete",
        issue: 42,
        job_id: "job-1",
        stage: "monitor",
        duration_secs: 1800,
      },
    );
    expect(filterEventsForIssue(events, "#42")).toHaveLength(2);
    const runs = summarizeTraceRuns(events);
    expect(runs[0]?.status).toBe("success");
    expect(renderTraceList(runs)).toContain("Recent pipeline runs");
    const rendered = renderTraceShow({
      issue: { number: "42", title: "Test Issue", state: "OPEN" },
      events,
      commits: ["abc1234 fix"],
      pullRequests: [],
      deployments: [],
    });
    expect(rendered).toContain("ISSUE");
    expect(rendered).toContain("Test Issue");
    expect(rendered).toContain("DEPLOYMENT");
  });
});

describe("otel domain", () => {
  test("computes Prometheus/JSON metrics, OTLP traces, Grafana dashboard, and health report", () => {
    const m = computeOtelMetrics(
      log(
        { type: "pipeline_start", issue: 1 },
        { type: "pipeline_complete", issue: 1, cost_usd: 1.5 },
        { type: "pipeline_start", issue: 2 },
        { type: "pipeline_failed", issue: 2, cost_usd: 0.75 },
      ),
    );
    expect(m.pipelinesTotal).toBe(2);
    expect(m.activePipelines).toBe(0);
    expect(m.costTotalUsd).toBe(2.25);
    expect(renderPrometheusMetrics(m)).toContain("shipwright_pipelines_total 2");
    expect(buildMetricsJson(m, "2026-12-18T00:00:00Z").metrics.pipelines_total.value).toBe(2);
    expect(
      buildOtlpTracePayload(log({ type: "pipeline_start", issue: 1 }), "4.1.0").resourceSpans,
    ).toHaveLength(1);
    expect(buildGrafanaDashboardJson().dashboard.panels.length).toBeGreaterThanOrEqual(4);
    expect(renderOtelReport(m)).toContain("Observability Health Report");
  });
});
