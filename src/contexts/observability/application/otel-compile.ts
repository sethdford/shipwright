/** Application use case for `shipwright otel-compile`. */
import type { FileReader } from "../../../shared/kernel/ports";
import { compileOtelToHoldouts, normalizeOtelPayload } from "../domain/otel-holdout";
import {
  parseOtelCompileArgs,
  renderCompiledTests,
  renderOtelCompileHelp,
  renderOtelCompileReport,
} from "../domain/otel-holdout-render";

export interface OtelCompileIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

function parseInput(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // fall through to JSONL parsing
    }
  }
  const items: unknown[] = [];
  for (const line of trimmed.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    items.push(JSON.parse(s));
  }
  return items;
}

export async function runOtelCompile(
  args: readonly string[],
  files: FileReader,
  io: OtelCompileIO,
): Promise<number> {
  const parsed = parseOtelCompileArgs(args);
  if (parsed.help) {
    io.out(renderOtelCompileHelp());
    return 0;
  }
  if (!parsed.inputPath) {
    io.err("otel-compile: --input <path> is required (use --help for usage)");
    return 1;
  }
  const res = await files.readText(parsed.inputPath);
  if (!res.ok) {
    io.err(`otel-compile: failed to read ${parsed.inputPath}: ${res.error.message}`);
    return 1;
  }
  let raw: unknown;
  try {
    raw = parseInput(res.value);
  } catch (e) {
    io.err(`otel-compile: invalid JSON/JSONL in ${parsed.inputPath}: ${String(e)}`);
    return 1;
  }

  const spans = normalizeOtelPayload(raw);
  const report = compileOtelToHoldouts(spans, {
    sloErrorRatePct: parsed.sloErrorPct,
    suiteId: parsed.suiteId,
  });

  if (parsed.emitTests) io.out(renderCompiledTests(report));
  else if (parsed.json) io.out(JSON.stringify(report, null, 2));
  else io.out(renderOtelCompileReport(report));

  if (parsed.failOnRollback && report.rollback.trigger) return 1;
  return 0;
}
