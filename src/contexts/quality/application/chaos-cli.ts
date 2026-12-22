/**
 * Shipwright v18.0 Pillar 5 (ADR-0043): F2 CLI handler for `shipwright chaos`.
 *
 * Runs deterministic adversarial fault injection, shrinks noisy traces with ddmin,
 * and proves each synthesized Z3 QF_LIA guard eliminates the fault class (`sat` -> `unsat`).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  CHAOS_SCENARIOS,
  type ChaosScenario,
  synthesizeChaosRegression,
} from "../domain/chaos-synthesizer";

export interface ChaosCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function runZ3Verdict(ws: WorkspaceStore, smt2: string): Promise<"sat" | "unsat" | "other"> {
  const res = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  const line = res.stdout.trim().split("\n")[0]?.trim() ?? "";
  if (line === "sat" || line === "unsat") return line;
  return "other";
}

async function bumpV18ChaosTelemetry(ws: WorkspaceStore, count: number): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v18-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const p = JSON.parse(raw) as unknown;
      if (p && typeof p === "object" && !Array.isArray(p)) cur = p as Record<string, unknown>;
    } catch {
      cur = {};
    }
  }
  cur.chaosInvariantsSynthesized =
    (typeof cur.chaosInvariantsSynthesized === "number" ? cur.chaosInvariantsSynthesized : 0) +
    count;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  const val = idx >= 0 ? args[idx + 1] : undefined;
  return val && !val.startsWith("--") ? val : undefined;
}

async function verifyScenario(ws: WorkspaceStore, scenario: ChaosScenario) {
  const synth = synthesizeChaosRegression(scenario);
  const [unguarded, guarded] = await Promise.all([
    runZ3Verdict(ws, synth.unguardedSmt2),
    runZ3Verdict(ws, synth.guardedSmt2),
  ]);
  const shrunk = synth.minimalTraceLength < synth.initialTraceLength;
  const passed =
    synth.faultReproduced &&
    synth.guardBlocksMinimalTrace &&
    shrunk &&
    unguarded === "sat" &&
    guarded === "unsat";
  return {
    scenarioId: synth.scenarioId,
    invariantName: synth.invariantName,
    initialTraceLength: synth.initialTraceLength,
    minimalTraceLength: synth.minimalTraceLength,
    guardBlocksMinimalTrace: synth.guardBlocksMinimalTrace,
    unguardedZ3: unguarded,
    guardedZ3: guarded,
    guardTsExpression: synth.guardTsExpression,
    passed,
  };
}

function emitChaosError(io: ChaosCliIO, json: boolean, msg: string): number {
  io.out(json ? JSON.stringify({ schema: "chaos-report-1", passed: false, error: msg }) : msg);
  return 2;
}

export async function runChaosCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ChaosCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out("Usage: shipwright chaos <run [--scenario id] | demo> [--json]");
    return 0;
  }
  const sub = args.find((a) => !a.startsWith("-"));
  if (sub && sub !== "run" && sub !== "demo") {
    return emitChaosError(io, json, `chaos [FAIL]: unknown subcommand '${sub}'`);
  }
  const hasScenarioFlag = args.includes("--scenario");
  const wanted = flagVal(args, "--scenario");
  if (hasScenarioFlag && !wanted) {
    return emitChaosError(io, json, "chaos [FAIL]: --scenario requires a scenario id");
  }
  const selected = wanted ? CHAOS_SCENARIOS.filter((s) => s.id === wanted) : CHAOS_SCENARIOS;
  if (selected.length === 0)
    return emitChaosError(io, json, `chaos [FAIL]: unknown scenario ${wanted}`);
  const results = await Promise.all(selected.map((s) => verifyScenario(ws, s)));
  const passed = results.every((r) => r.passed);
  if (passed) await bumpV18ChaosTelemetry(ws, results.length);
  const report = {
    schema: "chaos-report-1",
    passed,
    scenariosVerified: results.length,
    invariantsSynthesized: results.filter((r) => r.passed).length,
    results,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `chaos [${passed ? "PASS" : "FAIL"}]: verified=${results.length} synthesized=${report.invariantsSynthesized} (ddmin + Z3 sat->unsat)`,
  );
  return passed ? 0 : 2;
}
