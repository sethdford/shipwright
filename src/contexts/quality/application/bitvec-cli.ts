/**
 * Shipwright v14.0 Pillar 3 (ADR-0039): F2 CLI handler for `shipwright prove bitvec`.
 *
 * Executes live Z3 `QF_BV` bit-vector verification over fixed-width machine-word obligations
 * (proving guarded = `unsat` AND unguarded = `sat` counterexample for every preset), paired
 * with an independently verified bit-blasted RUP LRAT UNSAT certificate.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  ALL_BITVEC_PRESETS,
  type BitVecPresetId,
  type BitVecZ3Verdict,
  buildBitVecObligation,
  parseZ3BitVecOutput,
  synthesizeBitBlastLratProof,
} from "../domain/bitvec-prover";

export interface BitVecIO {
  out(line: string): void;
  err(line: string): void;
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function bumpV14BitVecTelemetry(
  ws: WorkspaceStore,
  bitvecDelta: number,
  lratDelta: number,
): Promise<void> {
  if (!ws.home || (bitvecDelta <= 0 && lratDelta <= 0)) return;
  const path = `${ws.home}/.shipwright/v14-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        cur = parsed as Record<string, unknown>;
      }
    } catch {
      cur = {};
    }
  }
  const prevBv = typeof cur.bitvecProofsCertified === "number" ? cur.bitvecProofsCertified : 0;
  const prevLr = typeof cur.lratCertsSynthesized === "number" ? cur.lratCertsSynthesized : 0;
  cur.bitvecProofsCertified = prevBv + bitvecDelta;
  cur.lratCertsSynthesized = prevLr + lratDelta;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function runSingleBitVec(
  id: BitVecPresetId,
  guarded: boolean,
  ws: WorkspaceStore,
): Promise<BitVecZ3Verdict> {
  const ob = buildBitVecObligation(id, guarded);
  const res = await ws
    .run(["z3", "-in", "-smt2"], { stdin: ob.smt2, timeoutMs: 10_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  return parseZ3BitVecOutput(id, guarded, res.stdout, res.stderr, res.exitCode);
}

function resolvePresets(raw: string | undefined): readonly BitVecPresetId[] | null {
  if (!raw || raw === "all") return ALL_BITVEC_PRESETS;
  return ALL_BITVEC_PRESETS.includes(raw as BitVecPresetId) ? [raw as BitVecPresetId] : null;
}

function emitBitVecReport(
  presetsCount: number,
  guardedResults: readonly BitVecZ3Verdict[],
  unguardedResults: readonly BitVecZ3Verdict[],
  lrat: ReturnType<typeof synthesizeBitBlastLratProof>,
  passed: boolean,
  json: boolean,
  io: BitVecIO,
): number {
  const report = {
    schema: "bitvec-lrat-report-1",
    passed,
    guardedAllSafe: guardedResults.every((r) => r.status === "PROVED_UNSAT"),
    unguardedAllCaught: unguardedResults.every((r) => r.status === "COUNTEREXAMPLE_SAT"),
    guardedResults,
    unguardedResults,
    bitBlastLrat: {
      property: lrat.property,
      verified: lrat.verified,
      stepsChecked: lrat.stepsChecked,
      reason: lrat.reason,
    },
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `prove bitvec [${wordFor(passed, "PASS", "FAIL")}]: ${guardedResults.filter((r) => r.status === "PROVED_UNSAT").length}/${presetsCount} guarded unsat, ${unguardedResults.filter((r) => r.status === "COUNTEREXAMPLE_SAT").length}/${presetsCount} unguarded caught, LRAT=${wordFor(lrat.verified, "VERIFIED", "FAIL")}`,
  );
  return passed ? 0 : 2;
}

export async function runProveBitvec(
  args: readonly string[],
  ws: WorkspaceStore,
  io: BitVecIO,
): Promise<number> {
  const json = args.includes("--json");
  const presetArg = flagVal(args, "--preset");
  const presets = resolvePresets(presetArg);
  if (!presets) {
    io.err(`✗ Unknown --preset '${presetArg}'. Valid: all, ${ALL_BITVEC_PRESETS.join(", ")}`);
    return 1;
  }
  const guardedResults: BitVecZ3Verdict[] = [];
  const unguardedResults: BitVecZ3Verdict[] = [];
  for (const id of presets) {
    guardedResults.push(await runSingleBitVec(id, true, ws));
    unguardedResults.push(await runSingleBitVec(id, false, ws));
  }
  const lrat = synthesizeBitBlastLratProof();
  const guardedAllSafe = guardedResults.every((r) => r.status === "PROVED_UNSAT");
  const unguardedAllCaught = unguardedResults.every((r) => r.status === "COUNTEREXAMPLE_SAT");
  const passed =
    !args.includes("--unguarded") && guardedAllSafe && unguardedAllCaught && lrat.verified;
  if (passed) await bumpV14BitVecTelemetry(ws, guardedResults.length, 1);
  return emitBitVecReport(presets.length, guardedResults, unguardedResults, lrat, passed, json, io);
}
