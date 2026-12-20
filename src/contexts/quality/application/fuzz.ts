/**
 * Shipwright v9.0 Pillar 1 (`SWE-Fuzz`, arXiv:2612.11350):
 * F2 application use case for `shipwright fuzz <corpus|self-test>`.
 */
import {
  emitFuzzRegressionTest,
  type FuzzInputKind,
  generateFuzzCorpus,
  runCrashFuzz,
} from "../domain/swe-fuzz";

export interface FuzzIO {
  out(text: string): void;
  err(text: string): void;
}

const HELP_TEXT = [
  "shipwright fuzz — Autonomous Differential & Coverage-Guided Fuzzer (SWE-Fuzz, v9.0)",
  "",
  "USAGE",
  "  shipwright fuzz corpus [--kind string|number|json] [--iterations 100] [--seed 42] [--json]",
  "  shipwright fuzz self-test [--iterations 80] [--seed 42] [--json]",
  "",
  "EXIT CODES",
  "  0  Fuzz campaign clean (PASS) or corpus generated",
  "  2  Unhandled crash or behavioral divergence discovered (CRASH_FOUND)",
].join("\n");

function parseFuzzArgs(args: readonly string[]): {
  readonly sub: string;
  readonly kind: FuzzInputKind;
  readonly iterations: number;
  readonly seed: number;
  readonly json: boolean;
} {
  const sub = args[0] ?? "help";
  let kind: FuzzInputKind = "string";
  let iterations = 80;
  let seed = 42;
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--kind" && args[i + 1]) {
      const k = args[++i];
      if (k === "string" || k === "number" || k === "json") kind = k;
    } else if (a === "--iterations" && args[i + 1]) {
      iterations = Math.max(1, Number(args[++i]) || 80);
    } else if (a === "--seed" && args[i + 1]) {
      seed = Number(args[++i]) || 42;
    } else if (a === "--json") {
      json = true;
    }
  }
  return { sub, kind, iterations, seed, json };
}

type FuzzTelemetryStore = {
  readonly home: string;
  readText(p: string): Promise<string | null>;
  writeText(p: string, c: string): Promise<void>;
};

async function recordFuzzTelemetry(
  ws: FuzzTelemetryStore | undefined,
  crashes: number,
): Promise<void> {
  if (!ws) return;
  const path = `${ws.home}/.shipwright/v9-telemetry.json`;
  let prev: Record<string, unknown> = {};
  try {
    const raw = await ws.readText(path);
    if (raw) prev = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    prev = {};
  }
  const next = {
    ...prev,
    fuzzRuns: (Number(prev.fuzzRuns ?? 0) || 0) + 1,
    crashesMinimized: (Number(prev.crashesMinimized ?? 0) || 0) + crashes,
    lastUpdatedAt: new Date().toISOString(),
  };
  await ws.writeText(path, `${JSON.stringify(next, null, 2)}\n`).catch(() => {});
}

async function runFuzzSelfTest(
  opts: ReturnType<typeof parseFuzzArgs>,
  io: FuzzIO,
  ws?: FuzzTelemetryStore,
): Promise<number> {
  const report = runCrashFuzz(
    "demoPathParser",
    (raw) => {
      if (raw.includes("..")) throw new Error("path traversal panic");
      return raw.trim();
    },
    { kind: opts.kind, iterations: opts.iterations, seed: opts.seed },
  );
  await recordFuzzTelemetry(ws, report.uniqueCrashes);
  const regression = report.findings[0]
    ? emitFuzzRegressionTest("demoPathParser", report.findings[0])
    : "";
  io.out(
    opts.json
      ? `${JSON.stringify({ ...report, regressionTest: regression }, null, 2)}\n`
      : `SWE-Fuzz self-test: ${report.verdict} (${report.uniqueCrashes} unique crash, minimized=${JSON.stringify(report.findings[0]?.minimizedInput ?? "")})\n`,
  );
  return report.verdict === "PASS" ? 0 : 2;
}

/** Runs `shipwright fuzz <corpus|self-test>` deterministically. */
export async function runFuzzCommand(
  args: readonly string[],
  io: FuzzIO,
  ws?: FuzzTelemetryStore,
): Promise<number> {
  const opts = parseFuzzArgs(args);
  if (opts.sub === "help" || opts.sub === "--help" || opts.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (opts.sub === "corpus") {
    const corpus = generateFuzzCorpus(opts.kind, opts.iterations, opts.seed);
    await recordFuzzTelemetry(ws, 0);
    const payload = { schema: 1, kind: opts.kind, seed: opts.seed, count: corpus.length, corpus };
    io.out(
      opts.json
        ? `${JSON.stringify(payload, null, 2)}\n`
        : `Generated ${corpus.length} fuzz seeds (kind=${opts.kind}, seed=${opts.seed})\n`,
    );
    return 0;
  }
  if (opts.sub === "self-test") return runFuzzSelfTest(opts, io, ws);
  io.err(`Unknown fuzz subcommand: ${opts.sub}\n\n${HELP_TEXT}\n`);
  return 1;
}
