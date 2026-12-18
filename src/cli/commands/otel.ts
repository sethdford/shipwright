/** Thin CLI command for `shipwright otel`. */
import { runOtel } from "../../contexts/observability";
import type { Command } from "../command";

export const otelCommand: Command = {
  name: "otel",
  aliases: [],
  summary: "OpenTelemetry metrics (Prometheus/JSON), OTLP traces, webhooks, and Grafana dashboards",
  usage: "shipwright otel <metrics|trace|export|webhook|dashboard|report|help> [options]",
  async run(args, ctx) {
    const store = ctx.observability().otel;
    if (!store) {
      ctx.io.err("otel store not configured\n");
      return 1;
    }
    return runOtel(
      args,
      store,
      {
        version: ctx.version,
        webhookUrl: ctx.env.OTEL_WEBHOOK_URL,
        otlpEndpoint: ctx.env.OTEL_EXPORTER_OTLP_ENDPOINT,
      },
      {
        out: (line) => ctx.io.out(`${line}\n`),
        err: (line) => ctx.io.err(`${line}\n`),
      },
    );
  },
};
