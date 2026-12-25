/**
 * Shipwright v18.0 Pillar 5 (ADR-0043): F2 CLI handler for `shipwright chaos`.
 *
 * Runs deterministic adversarial fault injection, shrinks noisy traces with ddmin,
 * and proves each synthesized Z3 QF_LIA guard eliminates the fault class (`sat` -> `unsat`).
 */

import { optionValue } from "../../../shared/kernel/flags";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runZ3, solverAnswer } from "../../../shared/kernel/solver";
import { wordFor } from "../../../shared/kernel/text";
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
  const res = await runZ3(ws, smt2);
  const answer = solverAnswer(res.stdout);
  return answer === "unknown" ? "other" : answer;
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
  const wanted = optionValue(args, "--scenario");
  if (hasScenarioFlag && !wanted) {
    return emitChaosError(io, json, "chaos [FAIL]: --scenario requires a scenario id");
  }
  const selected = wanted ? CHAOS_SCENARIOS.filter((s) => s.id === wanted) : CHAOS_SCENARIOS;
  if (selected.length === 0)
    return emitChaosError(io, json, `chaos [FAIL]: unknown scenario ${wanted}`);
  const results = await Promise.all(selected.map((s) => verifyScenario(ws, s)));
  const passed = results.every((r) => r.passed);
  const report = {
    schema: "chaos-report-1",
    sampleData: true,
    passed,
    scenariosVerified: results.length,
    invariantsSynthesized: results.filter((r) => r.passed).length,
    results,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `chaos [${wordFor(passed, "PASS", "FAIL")}]: verified=${results.length} synthesized=${report.invariantsSynthesized} (built-in fault models, not your code)`,
  );
  return passed ? 0 : 2;
}
