/**
 * Shipwright v7.0 Pillar 6 — Progressive Canary Rollout Controller Use Case (F2).
 */
import { readFlags } from "../../../shared/kernel/flags";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type CanaryDecision,
  evaluateProgressiveCanary,
  normalizeCanaryStage,
} from "../domain/progressive-canary";
import { runCanaryDro } from "./dro-cli";

export interface CanaryIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const HELP_TEXT = [
  "Usage:",
  "  shipwright canary evaluate --stage <1|10|50|100> --error-pct <n> --p99-ms <n> --samples <n> [--min-samples <n>] [--max-error-pct <n>] [--max-p99-ms <n>] [--service <name>] [--json]",
  "  shipwright canary dro <--demo | --samples N,N,...> [--costs USD,USD,...] [--limit MS --alpha A --epsilon E --drift D --budget USD] [--json]",
].join("\n");

interface CanaryArgs {
  readonly sub: string;
  readonly stage: number;
  readonly errorPct: number;
  readonly p99Ms: number;
  readonly samples: number;
  readonly maxErrorPct: number;
  readonly maxP99Ms: number;
  readonly minSamples: number;
  readonly service: string;
  readonly json: boolean;
}

const NUMBERS = [
  "--stage",
  "--error-pct",
  "--p99-ms",
  "--samples",
  "--max-error-pct",
  "--max-p99-ms",
  "--min-samples",
];

function parseCanaryArgs(args: readonly string[]): CanaryArgs {
  const [sub = "help", ...rest] = args;
  const flags = readFlags(rest, [...NUMBERS, "--service"]);
  const numberOf = (name: string, otherwise: number) => Number(flags.value(name) ?? otherwise);
  return {
    sub,
    stage: numberOf("--stage", 1),
    errorPct: numberOf("--error-pct", Number.NaN),
    p99Ms: numberOf("--p99-ms", Number.NaN),
    samples: numberOf("--samples", 0),
    maxErrorPct: numberOf("--max-error-pct", 1),
    maxP99Ms: numberOf("--max-p99-ms", 250),
    minSamples: numberOf("--min-samples", 100),
    service: flags.value("--service") ?? "api",
    json: flags.has("--json"),
  };
}

function renderCanary(d: CanaryDecision): string {
  const lines = [`canary: ${d.action} (${d.currentStage}% -> ${d.nextStage}%) — ${d.summary}`];
  if (d.compiledInvariant) lines.push(`  invariant: ${d.compiledInvariant}`);
  if (d.holdoutDirective) lines.push(`  holdout:   ${d.holdoutDirective}`);
  return `${lines.join("\n")}\n`;
}

async function persistCanaryTelemetry(ws: WorkspaceStore, d: CanaryDecision): Promise<void> {
  try {
    await ws.writeText(
      `${ws.home}/.shipwright/canary-latest.json`,
      `${JSON.stringify({ ...d, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    );
  } catch {
    // Telemetry persistence is best-effort
  }
}

export async function runCanary(
  args: readonly string[],
  io: CanaryIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const opts = parseCanaryArgs(args);
  if (opts.sub === "help" || opts.sub === "--help" || opts.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (opts.sub === "dro") return runCanaryDro(args.slice(1), io, ws);
  if (opts.sub !== "evaluate") {
    io.err(`Unknown canary subcommand: ${opts.sub}\n${HELP_TEXT}\n`);
    return 1;
  }
  if (![opts.errorPct, opts.p99Ms, opts.samples].every(Number.isFinite)) {
    io.err("✗ canary evaluate needs numbers for --error-pct, --p99-ms and --samples\n");
    return 2;
  }
  const decision = evaluateProgressiveCanary({
    stage: normalizeCanaryStage(opts.stage),
    errorRatePct: opts.errorPct,
    p99LatencyMs: opts.p99Ms,
    sampleCount: opts.samples,
    maxErrorRatePct: opts.maxErrorPct,
    maxP99LatencyMs: opts.maxP99Ms,
    minSamples: opts.minSamples,
    service: opts.service,
  });
  if (ws) await persistCanaryTelemetry(ws, decision);
  io.out(opts.json ? `${JSON.stringify(decision, null, 2)}\n` : renderCanary(decision));
  return decision.rollback ? 2 : 0;
}
