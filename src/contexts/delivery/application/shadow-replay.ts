/**
 * Shipwright v7.0 Pillar 4 — Differential Shadow-Twin Replay Application Use Case (F2).
 * Depends only on WorkspaceStore and ShadowHttpPort (zero direct I/O).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  evaluateShadowReplay,
  mineRuntimeInvariants,
  type ShadowReplayPair,
  type ShadowReplayReport,
  type ShadowResponse,
  type ShadowTraceEntry,
} from "../domain/shadow-replay";

export interface ShadowHttpPort {
  send(baseUrl: string, req: ShadowTraceEntry): Promise<ShadowResponse>;
}

export interface ShadowIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const HELP_TEXT = [
  "Usage:",
  "  shipwright shadow mine --traces <traces.json> [--out <invariants.json>] [--json]",
  "  shipwright shadow replay --base-url <url> --candidate-url <url> --traces <traces.json> [--min-eq 100] [--allow-path /p] [--json]",
  "  shipwright shadow compare --pairs <pairs.json> [--min-eq 100] [--allow-path /p] [--json]",
].join("\n");

interface ShadowArgs {
  readonly sub: string;
  readonly tracesPath: string;
  readonly pairsPath: string;
  readonly outPath: string;
  readonly baseUrl: string;
  readonly candidateUrl: string;
  readonly minEq: number;
  readonly maxLatencyRatio: number;
  readonly allowedPaths: readonly string[];
  readonly json: boolean;
}

function parseShadowArgs(args: readonly string[]): ShadowArgs {
  const sub = args[0] ?? "help";
  let tracesPath = "";
  let pairsPath = "";
  let outPath = "";
  let baseUrl = "";
  let candidateUrl = "";
  let minEq = 100;
  let maxLatencyRatio = 2.5;
  const allowedPaths: string[] = [];
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--traces" && args[i + 1]) tracesPath = args[++i] ?? "";
    else if (a === "--pairs" && args[i + 1]) pairsPath = args[++i] ?? "";
    else if (a === "--out" && args[i + 1]) outPath = args[++i] ?? "";
    else if (a === "--base-url" && args[i + 1]) baseUrl = args[++i] ?? "";
    else if (a === "--candidate-url" && args[i + 1]) candidateUrl = args[++i] ?? "";
    else if (a === "--min-eq" && args[i + 1]) minEq = Number(args[++i] ?? "100");
    else if (a === "--max-latency-ratio" && args[i + 1])
      maxLatencyRatio = Number(args[++i] ?? "2.5");
    else if (a === "--allow-path" && args[i + 1]) allowedPaths.push(args[++i] ?? "");
    else if (a === "--json") json = true;
  }
  return {
    sub,
    tracesPath,
    pairsPath,
    outPath,
    baseUrl,
    candidateUrl,
    minEq,
    maxLatencyRatio,
    allowedPaths,
    json,
  };
}

function renderReport(r: ShadowReplayReport): string {
  const lines = [
    `shadow: ${r.passed ? "EQUIVALENT" : "DRIFT_DETECTED"} (${r.equivalentCount}/${r.totalReplayed} = ${r.equivalencePct}%, unexpected=${r.unexpectedDrifts}, allowed=${r.allowedDrifts}, digest=${r.digest})`,
  ];
  for (const d of r.drifts.slice(0, 10)) {
    lines.push(`  ${d.allowed ? "~" : "!"} [${d.kind}] ${d.traceId} ${d.path}: ${d.detail}`);
  }
  return `${lines.join("\n")}\n`;
}

async function runMine(opts: ShadowArgs, ws: WorkspaceStore, io: ShadowIO): Promise<number> {
  if (!opts.tracesPath) {
    io.err("Missing --traces <file.json>\n");
    return 1;
  }
  const raw = await ws.readText(opts.tracesPath);
  if (raw === null) {
    io.err(`Failed to read traces: ${opts.tracesPath}\n`);
    return 1;
  }
  const traces = JSON.parse(raw) as readonly ShadowTraceEntry[];
  const invariants = mineRuntimeInvariants(traces);
  const payload = { schema: 1, traceCount: traces.length, invariants };
  if (opts.outPath) await ws.writeText(opts.outPath, `${JSON.stringify(payload, null, 2)}\n`);
  io.out(
    opts.json
      ? `${JSON.stringify(payload, null, 2)}\n`
      : `shadow mine: ${invariants.length} endpoint invariant(s) mined from ${traces.length} trace(s)\n`,
  );
  return 0;
}

async function loadReplayPairs(
  opts: ShadowArgs,
  ws: WorkspaceStore,
  http: ShadowHttpPort,
  io: ShadowIO,
): Promise<readonly ShadowReplayPair[] | null> {
  if (opts.sub === "compare") {
    if (!opts.pairsPath) {
      io.err("Missing --pairs <pairs.json>\n");
      return null;
    }
    const raw = await ws.readText(opts.pairsPath);
    if (raw === null) {
      io.err(`Failed to read pairs: ${opts.pairsPath}\n`);
      return null;
    }
    return JSON.parse(raw) as ShadowReplayPair[];
  }
  if (!opts.tracesPath || !opts.baseUrl || !opts.candidateUrl) {
    io.err("Missing --traces, --base-url, or --candidate-url\n");
    return null;
  }
  const raw = await ws.readText(opts.tracesPath);
  if (raw === null) {
    io.err(`Failed to read traces: ${opts.tracesPath}\n`);
    return null;
  }
  const traces = JSON.parse(raw) as readonly ShadowTraceEntry[];
  const pairs: ShadowReplayPair[] = [];
  for (const trace of traces) {
    const [baseline, candidate] = await Promise.all([
      http.send(opts.baseUrl, trace),
      http.send(opts.candidateUrl, trace),
    ]);
    pairs.push({ trace, baseline, candidate });
  }
  return pairs;
}

async function persistShadowTelemetry(
  ws: WorkspaceStore,
  report: ShadowReplayReport,
): Promise<void> {
  try {
    await ws.writeText(
      `${ws.home}/.shipwright/shadow-latest.json`,
      `${JSON.stringify(
        {
          passed: report.passed,
          totalReplayed: report.totalReplayed,
          equivalencePct: report.equivalencePct,
          unexpectedDrifts: report.unexpectedDrifts,
          digest: report.digest,
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
  } catch {
    // Telemetry persistence is best-effort
  }
}

async function runReplayOrCompare(
  opts: ShadowArgs,
  ws: WorkspaceStore,
  http: ShadowHttpPort,
  io: ShadowIO,
): Promise<number> {
  const pairs = await loadReplayPairs(opts, ws, http, io);
  if (!pairs) return 1;
  const report = evaluateShadowReplay(pairs, {
    minEquivalencePct: opts.minEq,
    maxLatencyRatio: opts.maxLatencyRatio,
    allowedPaths: opts.allowedPaths,
  });
  await persistShadowTelemetry(ws, report);
  io.out(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderReport(report));
  return report.passed ? 0 : 2;
}

export async function runShadow(
  args: readonly string[],
  ws: WorkspaceStore,
  http: ShadowHttpPort,
  io: ShadowIO,
): Promise<number> {
  const opts = parseShadowArgs(args);
  if (opts.sub === "help" || opts.sub === "--help" || opts.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (opts.sub === "mine") return runMine(opts, ws, io);
  if (opts.sub === "replay" || opts.sub === "compare") {
    return runReplayOrCompare(opts, ws, http, io);
  }
  io.err(`Unknown shadow subcommand: ${opts.sub}\n${HELP_TEXT}\n`);
  return 1;
}
