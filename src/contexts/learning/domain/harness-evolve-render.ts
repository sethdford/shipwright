/**
 * Argument parsing and human rendering for `shipwright evolve-harness`.
 * Pure domain (F1).
 */
import { renderFailureGraph } from "./failure-graph";
import type { HarnessEvolveReport } from "./harness-evolve";

export interface EvolveHarnessArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly mode: "gepa" | "mgm" | "hybrid";
  readonly eventsPath?: string;
  readonly baselineVariant?: string;
  readonly candidateVariant?: string;
  readonly alpha: number;
  readonly requirePromotion: boolean;
}

export function parseEvolveHarnessArgs(args: readonly string[]): EvolveHarnessArgs {
  let help = false;
  let json = false;
  let mode: "gepa" | "mgm" | "hybrid" = "gepa";
  let eventsPath: string | undefined;
  let baselineVariant: string | undefined;
  let candidateVariant: string | undefined;
  let alpha = 0.05;
  let requirePromotion = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h") help = true;
    else if (a === "--json") json = true;
    else if (a === "--require-promotion") requirePromotion = true;
    else if (a === "--mode" && args[i + 1]) {
      const m = args[++i];
      if (m === "mgm" || m === "hybrid" || m === "gepa") mode = m;
    } else if (a === "--events" && args[i + 1]) eventsPath = args[++i];
    else if (a === "--baseline" && args[i + 1]) baselineVariant = args[++i];
    else if (a === "--candidate" && args[i + 1]) candidateVariant = args[++i];
    else if (a === "--alpha" && args[i + 1]) {
      const v = Number(args[++i]);
      if (Number.isFinite(v) && v > 0 && v < 1) alpha = v;
    }
  }
  return {
    help,
    json,
    mode,
    eventsPath,
    baselineVariant,
    candidateVariant,
    alpha,
    requirePromotion,
  };
}

export function renderHarnessEvolveReport(report: HarnessEvolveReport): string {
  const lines = [
    `Shipwright Harness Evolution (${report.totalSamples} samples, Pareto frontier: ${report.paretoFrontier.join(", ") || "none"})`,
  ];
  for (const v of report.variants) {
    const tag = v.paretoOptimal ? "[PARETO]" : "        ";
    lines.push(
      `  ${tag} ${v.variant}: pass=${v.passRatePct}%  mutKill=${v.avgMutationKillPct}%  cost/PR=$${v.costPerMergedPrUsd.toFixed(2)}  (n=${v.runs})`,
    );
  }
  if (report.promotion) lines.push(`Promotion gate: ${report.promotion.reason}`);
  if (report.proposals.length > 0) {
    lines.push("Reflective mutation proposals:");
    for (const p of report.proposals) {
      lines.push(`  - [${p.category}] ${p.summary} (${p.expectedDelta}, n=${p.evidenceCount})`);
    }
  }
  lines.push(renderFailureGraph(report.failureGraph));
  return lines.join("\n");
}

export function renderEvolveHarnessHelp(): string {
  return [
    "Usage: shipwright evolve-harness [options]",
    "",
    "GEPA-style Reflective Pareto harness evolution + MGM cross-lineage scaffold evolution.",
    "",
    "Options:",
    "  --mode <gepa|mgm|hybrid>  Evolution strategy (default: gepa)",
    "  --events <path>           JSON/JSONL run samples (defaults to durable events store)",
    "  --baseline <variant>      Baseline harness variant for paired sign-test",
    "  --candidate <variant>     Candidate harness variant to evaluate for promotion",
    "  --alpha <p>               Significance threshold (default: 0.05)",
    "  --require-promotion       Exit 2 if candidate does not pass promotion/transfer gate",
    "  --json                    Output machine-readable JSON",
  ].join("\n");
}
