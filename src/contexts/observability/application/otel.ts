/** Application use case for `shipwright otel`. */
import {
  buildGrafanaDashboardJson,
  buildMetricsJson,
  buildOtlpTracePayload,
  computeOtelMetrics,
  type OtelEventRow,
  renderOtelHelp,
  renderOtelReport,
  renderPrometheusMetrics,
} from "../domain/otel";

export interface OtelStore {
  readEvents(): Promise<readonly OtelEventRow[]>;
  readQueueDepth(): Promise<number>;
  postJson(url: string, body: string): Promise<{ readonly ok: boolean; readonly message: string }>;
  nowIso(): string;
}

export interface OtelIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface OtelRuntimeConfig {
  readonly version: string;
  readonly webhookUrl?: string;
  readonly otlpEndpoint?: string;
}

async function handleWebhook(
  args: readonly string[],
  store: OtelStore,
  cfg: OtelRuntimeConfig,
  io: OtelIO,
): Promise<number> {
  const action = args[0] ?? "send";
  if (action !== "send") {
    io.err(`Unknown webhook action: ${action}`);
    return 1;
  }
  if (!cfg.webhookUrl?.trim()) {
    io.err("Error: OTEL_WEBHOOK_URL environment variable is not set");
    return 1;
  }
  const metrics = computeOtelMetrics(await store.readEvents(), await store.readQueueDepth());
  const res = await store.postJson(
    cfg.webhookUrl,
    JSON.stringify(buildMetricsJson(metrics, store.nowIso())),
  );
  if (!res.ok) {
    io.err(`Webhook failed: ${res.message}`);
    return 1;
  }
  io.out(`Webhook sent: ${res.message}`);
  return 0;
}

async function handleExport(store: OtelStore, cfg: OtelRuntimeConfig, io: OtelIO): Promise<number> {
  const payload = JSON.stringify(buildOtlpTracePayload(await store.readEvents(), cfg.version));
  if (!cfg.otlpEndpoint?.trim()) {
    io.out(payload);
    return 0;
  }
  const res = await store.postJson(cfg.otlpEndpoint, payload);
  io.out(
    res.ok ? `Exported OTLP payload to ${cfg.otlpEndpoint}` : `Export warning: ${res.message}`,
  );
  return res.ok ? 0 : 1;
}

export async function runOtel(
  args: readonly string[],
  store: OtelStore,
  cfg: OtelRuntimeConfig,
  io: OtelIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(renderOtelHelp());
    return 0;
  }
  if (sub === "metrics") {
    const metrics = computeOtelMetrics(await store.readEvents(), await store.readQueueDepth());
    io.out(
      args[1] === "json"
        ? JSON.stringify(buildMetricsJson(metrics, store.nowIso()), null, 2)
        : renderPrometheusMetrics(metrics),
    );
    return 0;
  }
  if (sub === "trace") {
    io.out(JSON.stringify(buildOtlpTracePayload(await store.readEvents(), cfg.version), null, 2));
    return 0;
  }
  if (sub === "dashboard") {
    io.out(JSON.stringify(buildGrafanaDashboardJson(), null, 2));
    return 0;
  }
  if (sub === "report") {
    const metrics = computeOtelMetrics(await store.readEvents(), await store.readQueueDepth());
    io.out(renderOtelReport(metrics));
    return 0;
  }
  if (sub === "export") return handleExport(store, cfg, io);
  if (sub === "webhook") return handleWebhook(args.slice(1), store, cfg, io);
  io.err(`Unknown command: ${sub}`);
  return 1;
}
