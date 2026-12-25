/**
 * Port of `scripts/sw-pipeline-composer.sh` (F2 — pure domain + IO only).
 */
import { tierFromPoints, tierFromWord } from "../../intelligence";
import {
  type ComposedPipeline,
  type ComposedStage,
  composePipeline,
  downgradeModels,
  estimateIterations,
  insertStage,
  validatePipeline,
} from "../domain/pipeline-composer";

export interface ComposerIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright pipeline-composer — Dynamic pipeline composition",
  "",
  "Usage:",
  "  shipwright pipeline-composer <command> [args...]",
  "",
  "Commands:",
  "  create    <analysis-json> [budget]        Compose pipeline from analysis",
  "  insert    <pipeline-json> <after> <stage> Insert stage after specified stage",
  "  downgrade <pipeline-json> <from-stage>    Downgrade models from stage onwards",
  "  estimate  <analysis-json>                 Estimate build iterations (1-50)",
  "  validate  <pipeline-json>                 Validate pipeline structure & ordering",
  "  help                                      Show this help",
].join("\n");

function parseJson(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The size that the analysis gives as a word (`high`, `complex`, `l`) or as 1 to 10. */
function sizeOf(raw: unknown) {
  if (typeof raw === "number") return tierFromPoints(raw);
  if (typeof raw !== "string") return undefined;
  if (raw.toLowerCase() === "fast") return "trivial";
  return raw.toLowerCase() === "critical" ? "xl" : tierFromWord(raw);
}

/** Takes an analysis as `triage analyze`, `intelligence analyze` or a person writes it. */
function readAnalysis(raw: string | undefined) {
  const { complexity, risk, risk_level, security } = parseJson(raw) ?? {};
  const size = sizeOf(complexity);
  const level = risk ?? risk_level;
  return {
    ...(size ? { size } : {}),
    ...(typeof level === "string" ? { risk: level } : {}),
    security: Boolean(security),
  };
}

function handleInsertOrDowngrade(sub: string, args: readonly string[], io: ComposerIO): number {
  const parsed = parseJson(args[1]) as ComposedPipeline | null;
  const target = args[2] ?? "";
  const valid = validatePipeline(parsed);
  if (!parsed || !valid.ok) {
    io.err(valid.error ?? "Invalid pipeline JSON");
    return 1;
  }
  if (sub === "insert") {
    const stage: ComposedStage = (parseJson(args[3]) as ComposedStage | null) ?? {
      id: args[3] || "custom",
      model: "sonnet",
      enabled: true,
    };
    const next = insertStage(parsed, target, stage);
    if (!next) {
      io.err(`Stage '${target}' not found`);
      return 1;
    }
    io.out(JSON.stringify(next));
    return 0;
  }
  const down = downgradeModels(parsed, target);
  if (!down) {
    io.err(`Stage '${target}' not found`);
    return 1;
  }
  io.out(JSON.stringify(down));
  return 0;
}

export async function runPipelineComposer(
  args: readonly string[],
  io: ComposerIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (args[1] && (sub === "create" || sub === "estimate") && !parseJson(args[1])) {
    io.err(`Not a JSON analysis: ${args[1]}`);
    return 1;
  }
  if (sub === "create") {
    const analysis = readAnalysis(args[1]);
    const budget = args[2] ? Number(args[2]) : undefined;
    io.out(JSON.stringify(composePipeline(analysis, Number.isFinite(budget) ? budget : undefined)));
    return 0;
  }
  if (sub === "insert" || sub === "downgrade") return handleInsertOrDowngrade(sub, args, io);
  if (sub === "estimate") {
    io.out(String(estimateIterations(readAnalysis(args[1]).size)));
    return 0;
  }
  if (sub === "validate") {
    const res = validatePipeline(parseJson(args[1]));
    if (!res.ok) {
      io.err(res.error ?? "Invalid pipeline");
      return 1;
    }
    io.out("Pipeline valid");
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
