/**
 * Shipwright v18.0 Pillar 4 (ADR-0043): F2 CLI handler for `shipwright compose`.
 *
 * Verifies multi-service Assume-Guarantee topologies with live Z3 QF_LIA proofs,
 * catching cascading retry storms, auth downgrades, and worst-case SLO breaches.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import {
  AUTH_DOWNGRADE_TOPOLOGY,
  analyzeCompositionTopology,
  type CompositionTopology,
  RETRY_STORM_TOPOLOGY,
  SAFE_PAYMENT_TOPOLOGY,
} from "../domain/assume-guarantee";

export interface ComposeCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function runZ3Status(ws: WorkspaceStore, smt2: string): Promise<"unsat" | "sat" | "error"> {
  const res = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  const first = res.stdout.trim().split("\n")[0]?.trim() ?? "";
  if (first === "unsat" || first === "sat") return first;
  return "error";
}

async function bumpV18ComposeTelemetry(ws: WorkspaceStore): Promise<void> {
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
  cur.compositionsProved =
    (typeof cur.compositionsProved === "number" ? cur.compositionsProved : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  const val = idx >= 0 ? args[idx + 1] : undefined;
  return val && !val.startsWith("--") ? val : undefined;
}

function emitComposeError(io: ComposeCliIO, json: boolean, msg: string): number {
  io.out(json ? JSON.stringify({ schema: "compose-verify-1", passed: false, error: msg }) : msg);
  return 2;
}

async function verifyTopologyFile(
  file: string,
  ws: WorkspaceStore,
  json: boolean,
  io: ComposeCliIO,
): Promise<number> {
  const raw = await ws.readText(file).catch(() => null);
  if (!raw) return emitComposeError(io, json, `compose verify [FAIL]: cannot read ${file}`);
  try {
    const topo = JSON.parse(raw) as CompositionTopology;
    const analysis = analyzeCompositionTopology(topo);
    const z3Status = await runZ3Status(ws, analysis.smt2);
    const z3Unsat = z3Status === "unsat";
    const passed =
      analysis.acyclic &&
      analysis.edgeViolations.length === 0 &&
      analysis.sloSatisfied &&
      analysis.retryStormSafe &&
      z3Unsat;
    if (passed) await bumpV18ComposeTelemetry(ws);
    const report = {
      schema: "compose-verify-1",
      file,
      passed,
      z3Unsat,
      z3Status,
      worstCaseLatencyMs: analysis.worstCaseLatencyMs,
      maxRetryProduct: analysis.maxRetryProduct,
      edgeViolations: analysis.edgeViolations,
    };
    io.out(
      json
        ? JSON.stringify(report, null, 2)
        : `compose verify [${wordFor(passed, "PASS", "FAIL")}]: latency=${analysis.worstCaseLatencyMs}ms retryProd=${analysis.maxRetryProduct}x z3=${z3Status}`,
    );
    return passed ? 0 : 2;
  } catch {
    return emitComposeError(io, json, "compose verify [FAIL]: invalid JSON topology");
  }
}

async function runComposeDemo(
  ws: WorkspaceStore,
  json: boolean,
  io: ComposeCliIO,
): Promise<number> {
  const safe = analyzeCompositionTopology(SAFE_PAYMENT_TOPOLOGY);
  const storm = analyzeCompositionTopology(RETRY_STORM_TOPOLOGY);
  const auth = analyzeCompositionTopology(AUTH_DOWNGRADE_TOPOLOGY);
  const [safeZ3, stormZ3, authZ3] = await Promise.all([
    runZ3Status(ws, safe.smt2),
    runZ3Status(ws, storm.smt2),
    runZ3Status(ws, auth.smt2),
  ]);
  const passed =
    safeZ3 === "unsat" && stormZ3 === "sat" && authZ3 === "sat" && safe.edgeViolations.length === 0;
  const report = {
    schema: "compose-report-1",
    passed,
    safeMeshProved: safeZ3 === "unsat",
    worstCaseLatencyMs: safe.worstCaseLatencyMs,
    retryStormRejected: stormZ3 === "sat",
    retryStormProduct: storm.maxRetryProduct,
    authDowngradeRejected: authZ3 === "sat",
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `compose [${wordFor(passed, "PASS", "FAIL")}]: safeMesh=${safeZ3} (${safe.worstCaseLatencyMs}ms) stormBlocked=${stormZ3 === "sat"} (${storm.maxRetryProduct}x) authDowngradeBlocked=${authZ3 === "sat"}`,
  );
  return passed ? 0 : 2;
}

export async function runComposeCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ComposeCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out("Usage: shipwright compose <verify --file topology.json | demo> [--json]");
    return 0;
  }
  const sub = args.find((a) => !a.startsWith("-"));
  if (sub === "verify" || args.includes("--file")) {
    const file = flagVal(args, "--file");
    if (!file)
      return emitComposeError(
        io,
        json,
        "compose verify [FAIL]: --file <topology.json> is required",
      );
    return verifyTopologyFile(file, ws, json, io);
  }
  if (sub && sub !== "demo") {
    return emitComposeError(io, json, `compose [FAIL]: unknown subcommand '${sub}'`);
  }
  const refused = refuseWithoutInput(args, "compose", "--file topology.json", io);
  if (refused !== null) return refused;
  return runComposeDemo(ws, json, io);
}
