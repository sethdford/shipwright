/**
 * Argument parsing and human rendering for `shipwright evolve-harness`.
 * Pure domain (F1).
 */
import { readFlags } from "../../../shared/kernel/flags";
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

const MODES = ["gepa", "mgm", "hybrid"] as const;

export function parseEvolveHarnessArgs(args: readonly string[]): EvolveHarnessArgs {
  const valued = ["--mode", "--events", "--baseline", "--candidate", "--alpha"];
  const flags = readFlags(args, valued);
  const alpha = Number(flags.value("--alpha"));
  return {
    help: flags.has("--help", "-h"),
    json: flags.has("--json"),
    mode: MODES.find((mode) => mode === flags.value("--mode")) ?? "gepa",
    eventsPath: flags.value("--events"),
    baselineVariant: flags.value("--baseline"),
    candidateVariant: flags.value("--candidate"),
    alpha: alpha > 0 && alpha < 1 ? alpha : 0.05,
    requirePromotion: flags.has("--require-promotion"),
  };
}

export function renderHarnessEvolveReport(report: HarnessEvolveReport): string {
  const lines = [
    `Shipwright Harness Evolution (${report.totalSamples} finished runs, Pareto frontier: ${report.paretoFrontier.join(", ") || "none"})`,
  ];
  for (const v of report.variants) {
    const tag = v.paretoOptimal ? "[PARETO]" : "        ";
    const kill = v.avgMutationKillPct === null ? "not measured" : `${v.avgMutationKillPct}%`;
    const cost = v.costPerPassUsd === null ? "not recorded" : `$${v.costPerPassUsd.toFixed(2)}`;
    lines.push(
      `  ${tag} ${v.variant}: pass=${v.passRatePct}%  mutKill=${kill}  cost/pass=${cost}  (n=${v.runs})`,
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
