/**
 * Shipwright v18.0 Pillar 4 (ADR-0043): F2 CLI handler for `shipwright compose`.
 *
 * Verifies multi-service Assume-Guarantee topologies with live Z3 QF_LIA proofs,
 * catching cascading retry storms, auth downgrades, and worst-case SLO breaches.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { analyzeCompositionTopology, type CompositionTopology } from "../domain/assume-guarantee";
import {
  AUTH_DOWNGRADE_TOPOLOGY,
  RETRY_STORM_TOPOLOGY,
  SAFE_PAYMENT_TOPOLOGY,
} from "../domain/sample-topologies";

export interface ComposeCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function isZ3Unsat(ws: WorkspaceStore, smt2: string): Promise<boolean> {
  const res = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  return (res.stdout.trim().split("\n")[0]?.trim() ?? "") === "unsat";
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
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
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
    const z3Unsat = await isZ3Unsat(ws, analysis.smt2);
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
      worstCaseLatencyMs: analysis.worstCaseLatencyMs,
      maxRetryProduct: analysis.maxRetryProduct,
      edgeViolations: analysis.edgeViolations,
    };
    io.out(
      json
        ? JSON.stringify(report, null, 2)
        : `compose verify [${passed ? "PASS" : "FAIL"}]: latency=${analysis.worstCaseLatencyMs}ms retryProd=${analysis.maxRetryProduct}x z3Unsat=${z3Unsat}`,
    );
    return passed ? 0 : 2;
  } catch {
    return emitComposeError(io, json, "compose verify [FAIL]: invalid JSON topology");
  }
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
  const file = flagVal(args, "--file");
  if (file) return verifyTopologyFile(file, ws, json, io);
  const refused = refuseWithoutInput(args, "compose", "--file topology.json", io);
  if (refused !== null) return refused;
  const safe = analyzeCompositionTopology(SAFE_PAYMENT_TOPOLOGY);
  const storm = analyzeCompositionTopology(RETRY_STORM_TOPOLOGY);
  const auth = analyzeCompositionTopology(AUTH_DOWNGRADE_TOPOLOGY);
  const [safeUnsat, stormUnsat, authUnsat] = await Promise.all([
    isZ3Unsat(ws, safe.smt2),
    isZ3Unsat(ws, storm.smt2),
    isZ3Unsat(ws, auth.smt2),
  ]);
  const passed = safeUnsat && !stormUnsat && !authUnsat && safe.edgeViolations.length === 0;
  const report = {
    schema: "compose-report-1",
    passed,
    safeMeshProved: safeUnsat,
    worstCaseLatencyMs: safe.worstCaseLatencyMs,
    retryStormRejected: !stormUnsat,
    retryStormProduct: storm.maxRetryProduct,
    authDowngradeRejected: !authUnsat,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `compose [${passed ? "PASS" : "FAIL"}]: safeMesh=${safeUnsat} (${safe.worstCaseLatencyMs}ms) stormBlocked=${!stormUnsat} (${storm.maxRetryProduct}x) authDowngradeBlocked=${!authUnsat}`,
  );
  return passed ? 0 : 2;
}
