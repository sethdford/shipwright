/**
 * Shipwright v17.0 Pillar 1 (ADR-0042): F2 CLI handler for `shipwright protocol`.
 *
 * Runs live Z3 Bounded Model Checking (QF_LIA) over multi-step distributed state
 * machines (Shipwright's own F10 lease/fence protocol, distributed sagas, or real
 * user `--file protocol.json` specs) with concrete counterexample trace extraction.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import {
  BROKEN_UNFENCED_LEASE_PROTOCOL,
  type CounterexampleStep,
  compileProtocolSafetyBmc,
  DISTRIBUTED_SAGA_PROTOCOL,
  type ProtocolSpec,
  parseProtocolCounterexample,
  SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
} from "../domain/protocol-bmc";
import { runProtocolInductiveMode } from "./protocol-inductive-runner";

export interface ProtocolCliIO {
  out(line: string): void;
  err(line: string): void;
}

interface BmcRunResult {
  readonly protocol: string;
  readonly steps: number;
  readonly proved: boolean;
  readonly verdict: "PROVED_UNSAT" | "COUNTEREXAMPLE_SAT" | "ERROR";
  readonly counterexample: readonly CounterexampleStep[];
  readonly detail: string;
}

async function bumpV17ProtocolTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v17-telemetry.json`;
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
  cur.protocolProofsPassed =
    (typeof cur.protocolProofsPassed === "number" ? cur.protocolProofsPassed : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function fetchCounterexampleTrace(
  ws: WorkspaceStore,
  spec: ProtocolSpec,
): Promise<readonly CounterexampleStep[]> {
  const withModel = compileProtocolSafetyBmc(spec, true);
  const m = await ws
    .run(["z3", "-in"], { stdin: withModel.smt2, timeoutMs: 20_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return parseProtocolCounterexample(m.stdout, spec.variables, spec.steps);
}

function bmcResult(
  spec: ProtocolSpec,
  verdict: BmcRunResult["verdict"],
  detail: string,
  counterexample: readonly CounterexampleStep[] = [],
): BmcRunResult {
  return {
    protocol: spec.name,
    steps: spec.steps,
    proved: verdict === "PROVED_UNSAT",
    verdict,
    counterexample,
    detail,
  };
}

async function runZ3Bmc(ws: WorkspaceStore, spec: ProtocolSpec): Promise<BmcRunResult> {
  const compiled = compileProtocolSafetyBmc(spec, false);
  if (!compiled.valid) return bmcResult(spec, "ERROR", compiled.errors.join("; "));
  const r = await ws
    .run(["z3", "-in"], { stdin: compiled.smt2, timeoutMs: 20_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  const first = r.stdout.trim().split("\n")[0]?.trim() ?? "";
  if (first === "unsat") {
    return bmcResult(
      spec,
      "PROVED_UNSAT",
      `Safety invariant proved across all ${spec.steps}-step interleavings.`,
    );
  }
  if (first === "sat") {
    const trace = await fetchCounterexampleTrace(ws, spec);
    return bmcResult(
      spec,
      "COUNTEREXAMPLE_SAT",
      `Safety violation found within ${spec.steps} steps.`,
      trace,
    );
  }
  return bmcResult(spec, "ERROR", (r.stderr || r.stdout || "z3 error").slice(0, 200));
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function emitProtocolFail(io: ProtocolCliIO, json: boolean, msg: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "protocol-bmc-report-1", passed: false, error: msg })
      : `protocol [FAIL]: ${msg}`,
  );
  return 2;
}

async function runProtocolFileVerify(
  file: string,
  stepsOverride: number | undefined,
  ws: WorkspaceStore,
  json: boolean,
  io: ProtocolCliIO,
): Promise<number> {
  const raw = await ws.readText(file).catch(() => null);
  if (!raw) return emitProtocolFail(io, json, `cannot read ${file}`);
  let spec: ProtocolSpec;
  try {
    spec = JSON.parse(raw) as ProtocolSpec;
  } catch {
    return emitProtocolFail(io, json, `invalid JSON in ${file}`);
  }
  if (stepsOverride !== undefined) spec = { ...spec, steps: stepsOverride };
  const res = await runZ3Bmc(ws, spec);
  if (res.proved) await bumpV17ProtocolTelemetry(ws);
  const report = {
    schema: "protocol-bmc-report-1",
    mode: "file",
    file,
    passed: res.proved,
    ...res,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `protocol verify [${wordFor(res.proved, "PASS", "FAIL")}]: ${spec.name} k=${spec.steps} verdict=${res.verdict}`,
  );
  return res.proved ? 0 : 2;
}

async function runProtocolDemo(
  stepsOverride: number | undefined,
  ws: WorkspaceStore,
  json: boolean,
  io: ProtocolCliIO,
): Promise<number> {
  const k = stepsOverride ?? 6;
  const [fencedLease, brokenLease, saga] = await Promise.all([
    runZ3Bmc(ws, { ...SHIPWRIGHT_FENCED_LEASE_PROTOCOL, steps: k }),
    runZ3Bmc(ws, { ...BROKEN_UNFENCED_LEASE_PROTOCOL, steps: k }),
    runZ3Bmc(ws, { ...DISTRIBUTED_SAGA_PROTOCOL, steps: k }),
  ]);
  const splitBrainCaught =
    brokenLease.verdict === "COUNTEREXAMPLE_SAT" && brokenLease.counterexample.length > 0;
  const passed = fencedLease.proved && splitBrainCaught && saga.proved;
  const report = {
    schema: "protocol-bmc-report-1",
    passed,
    horizonSteps: k,
    fencedLeaseProved: fencedLease.proved,
    splitBrainCounterexampleCaught: splitBrainCaught,
    splitBrainTraceSteps: brokenLease.counterexample.length,
    distributedSagaProved: saga.proved,
    results: { fencedLease, brokenLease, saga },
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `protocol [${wordFor(passed, "PASS", "FAIL")}]: k=${k} lease=${fencedLease.verdict} splitBrainCaught=${splitBrainCaught} saga=${saga.verdict}`,
  );
  return passed ? 0 : 2;
}

function parseStrictSteps(
  args: readonly string[],
): { readonly ok: true; readonly steps?: number } | { readonly ok: false; readonly err: string } {
  if (!args.includes("--steps")) return { ok: true };
  const raw = flagVal(args, "--steps");
  if (!raw || !/^\d+$/.test(raw)) {
    return { ok: false, err: "--steps must be an integer between 1 and 20" };
  }
  const n = Number.parseInt(raw, 10);
  if (n < 1 || n > 20) return { ok: false, err: "--steps must be between 1 and 20" };
  return { ok: true, steps: n };
}

export async function runProtocolCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ProtocolCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright protocol <verify --file protocol.json | --inductive [--file protocol.json] [--require-lean] | demo> [--steps K] [--json]",
    );
    return 0;
  }
  const parsedSteps = parseStrictSteps(args);
  if (!parsedSteps.ok) return emitProtocolFail(io, json, parsedSteps.err);
  const file = flagVal(args, "--file");
  if (args.includes("--file") && !file) {
    return emitProtocolFail(io, json, "--file requires a protocol JSON path");
  }
  if (args.includes("--inductive")) {
    return runProtocolInductiveMode(ws, json, io, {
      file,
      steps: parsedSteps.steps,
      requireLean: args.includes("--require-lean"),
    });
  }
  const sub = args.find((a) => !a.startsWith("-"));
  if (sub === "verify" || args.includes("--file")) {
    if (!file) return emitProtocolFail(io, json, "verify requires --file <protocol.json>");
    return runProtocolFileVerify(file, parsedSteps.steps, ws, json, io);
  }
  if (sub && sub !== "demo") {
    return emitProtocolFail(io, json, `unknown subcommand '${sub}'`);
  }
  const refused = refuseWithoutInput(args, "protocol", "--file protocol.json", io);
  if (refused !== null) return refused;
  return runProtocolDemo(parsedSteps.steps, ws, json, io);
}
