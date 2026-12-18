/** Application use case for `shipwright evolve-harness`. */
import type { FileReader } from "../../../shared/kernel/ports";
import { evolveHarness, type HarnessRunSample } from "../domain/harness-evolve";
import {
  parseEvolveHarnessArgs,
  renderEvolveHarnessHelp,
  renderHarnessEvolveReport,
} from "../domain/harness-evolve-render";

export interface EvolveHarnessIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface EvolveHarnessDeps {
  readonly files: FileReader;
  readonly readDefaultEvents?: () => Promise<readonly Record<string, unknown>[]>;
}

function parseRecords(raw: string): readonly Record<string, unknown>[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  }
  const out: Record<string, unknown>[] = [];
  for (const line of trimmed.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === "object") out.push(obj as Record<string, unknown>);
    } catch {
      // skip malformed JSONL line
    }
  }
  return out;
}

function toSample(rec: Record<string, unknown>, idx: number): HarnessRunSample | null {
  const runId = String(rec.runId ?? rec.run_id ?? rec.issue ?? `run-${idx}`);
  const variant = String(rec.variant ?? rec.harness_variant ?? rec.model ?? "default");
  const status = typeof rec.status === "string" ? rec.status : undefined;
  const passed =
    typeof rec.passed === "boolean"
      ? rec.passed
      : status
        ? status === "success" || status === "completed" || status === "merged"
        : rec.type === "pipeline_completed";
  return {
    runId,
    variant,
    passed,
    mutationKillPct: typeof rec.mutationKillPct === "number" ? rec.mutationKillPct : undefined,
    costUsd:
      typeof rec.costUsd === "number"
        ? rec.costUsd
        : typeof rec.cost_usd === "number"
          ? rec.cost_usd
          : undefined,
    failureClass:
      typeof rec.failureClass === "string"
        ? rec.failureClass
        : typeof rec.failure_class === "string"
          ? rec.failure_class
          : undefined,
    file: typeof rec.file === "string" ? rec.file : undefined,
    symbol: typeof rec.symbol === "string" ? rec.symbol : undefined,
    reworkCycles: typeof rec.reworkCycles === "number" ? rec.reworkCycles : undefined,
    survivingMutants: typeof rec.survivingMutants === "number" ? rec.survivingMutants : undefined,
    ts: typeof rec.ts === "string" ? rec.ts : undefined,
  };
}

export async function runEvolveHarness(
  args: readonly string[],
  deps: EvolveHarnessDeps,
  io: EvolveHarnessIO,
): Promise<number> {
  const parsed = parseEvolveHarnessArgs(args);
  if (parsed.help) {
    io.out(renderEvolveHarnessHelp());
    return 0;
  }
  let rawRecords: readonly Record<string, unknown>[] = [];
  if (parsed.eventsPath) {
    const res = await deps.files.readText(parsed.eventsPath);
    if (!res.ok) {
      io.err(`evolve-harness: failed to read ${parsed.eventsPath}: ${res.error.message}`);
      return 1;
    }
    try {
      rawRecords = parseRecords(res.value);
    } catch (e) {
      io.err(`evolve-harness: invalid JSON in ${parsed.eventsPath}: ${String(e)}`);
      return 1;
    }
  } else if (deps.readDefaultEvents) {
    rawRecords = await deps.readDefaultEvents();
  }

  const samples = rawRecords.map(toSample).filter((s): s is HarnessRunSample => s !== null);
  const report = evolveHarness(samples, {
    baselineVariant: parsed.baselineVariant,
    candidateVariant: parsed.candidateVariant,
    alpha: parsed.alpha,
  });
  io.out(parsed.json ? JSON.stringify(report, null, 2) : renderHarnessEvolveReport(report));
  if (parsed.requirePromotion && !report.promotion?.promoted) return 2;
  return 0;
}
