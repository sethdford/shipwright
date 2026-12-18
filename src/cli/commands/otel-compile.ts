/** Thin CLI command for `shipwright otel-compile`. */
import { runOtelCompile } from "../../contexts/observability";
import type { Command } from "../command";

export const otelCompileCommand: Command = {
  name: "otel-compile",
  aliases: [],
  summary:
    "Compile production OTel/OTLP error spans into permanent HoldoutCase scenarios, Bun regression tests, and SLO rollback gates",
  usage:
    "shipwright otel-compile --input <path> [--slo-error-pct N] [--emit-tests] [--fail-on-rollback] [--json]",
  async run(args, ctx) {
    return runOtelCompile(args, ctx.files(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
