/**
 * Shipwright v16.0 Pack 2 (ADR-0041): F2 CLI handler for `shipwright data`.
 *
 * Verifies SQL/dbt schema evolution, runs live Z3 column-level PII IFC non-interference
 * (catching unredacted PII leak & proving SHA-256 declassified projection unsat), proves
 * row-level financial/null-rate/Shadow-Twin drift bounds in Z3, and executes an F10-fenced
 * exactly-once partition backfill against real Durability.
 */

import type { Durability, FenceToken, IdempotencyKey } from "../../../shared/kernel/durability";
import { idempotencyKey } from "../../../shared/kernel/durability";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import {
  auditColumnIfcFlow,
  checkSchemaEvolution,
  compileDataInvariantSmt,
  parseZ3DataVerdict,
  type TableColumn,
} from "../domain/data-pipeline-verifier";

export interface DataCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function runZ3(ws: WorkspaceStore, smt2: string) {
  const res = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  return parseZ3DataVerdict(res.exitCode, res.stdout, res.stderr);
}

async function bumpV16DataTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v16-telemetry.json`;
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
  cur.dataPipelinesProved =
    (typeof cur.dataPipelinesProved === "number" ? cur.dataPipelinesProved : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function verifyFencedPartitionBackfill(durability: Durability) {
  const runId = `data-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const enq = await durability.queue.enqueue({
    pool: "data-backfill",
    runId,
    dedupeKey: `data:orders:2026-12-21:${runId}`,
    payload: { table: "orders_daily", partitionDt: "2026-12-21" },
  });
  if (!enq.ok) return { loaded: false, idempotentReplay: false, staleFenceRejected: false };
  const claimed = await durability.queue.claim("data-backfill", "data-worker", 30_000);
  if (!claimed.ok || !claimed.value) {
    return { loaded: false, idempotentReplay: false, staleFenceRejected: false };
  }
  const fence: FenceToken = claimed.value.fence;
  const key: IdempotencyKey = idempotencyKey(runId, "partition", "orders_daily", "2026-12-21");
  const b1 = await durability.sideEffects.begin(fence, key);
  const f1 = b1.ok ? await durability.sideEffects.finish(fence, key, { rows: 100_420 }) : b1;
  const replay = await durability.sideEffects.begin(fence, key);
  const stale = await durability.sideEffects.begin(
    { workId: fence.workId, epoch: fence.epoch - 1 },
    idempotencyKey(runId, "partition-stale", "orders_daily"),
  );
  await durability.queue.complete(fence, "succeeded");
  return {
    loaded: Boolean(b1.ok && f1.ok),
    idempotentReplay: Boolean(replay.ok && replay.value.state === "done"),
    staleFenceRejected: !stale.ok && stale.error.kind === "stale_fence",
  };
}

async function runDemoDataChecks(ws: WorkspaceStore, durability: Durability) {
  const baseSchema: readonly TableColumn[] = [
    { name: "order_id", type: "int", nullable: false, classification: "INTERNAL" },
    { name: "customer_email", type: "text", nullable: false, classification: "PII" },
    { name: "revenue_cents", type: "bigint", nullable: false, classification: "INTERNAL" },
  ];
  const nextSchema: readonly TableColumn[] = [
    { name: "order_id", type: "bigint", nullable: false, classification: "INTERNAL" },
    { name: "customer_email", type: "text", nullable: false, classification: "PII" },
    { name: "revenue_cents", type: "bigint", nullable: false, classification: "INTERNAL" },
  ];
  const schema = checkSchemaEvolution(baseSchema, nextSchema);
  const edge = {
    sourceTable: "raw_orders",
    sourceColumn: "customer_email",
    sourceClass: "PII" as const,
    sinkTable: "public_analytics_mart",
    sinkMaxClass: "PUBLIC" as const,
  };
  const z3SafeIfc = await runZ3(
    ws,
    auditColumnIfcFlow([{ ...edge, declassifier: "hash_sha256" }]).smt2,
  );
  const z3LeakIfc = await runZ3(ws, auditColumnIfcFlow([{ ...edge, declassifier: "none" }]).smt2);
  const invSmt = compileDataInvariantSmt({
    baselineRows: 100_000,
    candidateRows: 100_420,
    revenueCents: 48_920_000,
    creditsCents: 48_920_000,
    debitsCents: 48_920_000,
    nullCount: 12,
    maxNullRateBps: 50,
    maxRowDriftBps: 100,
  });
  const z3Invariants = await runZ3(ws, invSmt);
  const backfill = await verifyFencedPartitionBackfill(durability);
  return { schema, z3SafeIfc, z3LeakIfc, z3Invariants, backfill };
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

interface DataPipelineSpec {
  readonly baselineSchema?: readonly TableColumn[];
  readonly nextSchema?: readonly TableColumn[];
  readonly lineage?: Parameters<typeof auditColumnIfcFlow>[0];
  readonly metrics?: Parameters<typeof compileDataInvariantSmt>[0];
}

async function parseDataSpec(file: string, ws: WorkspaceStore): Promise<DataPipelineSpec | null> {
  const raw = await ws.readText(file).catch(() => null);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as unknown;
    return p && typeof p === "object" && !Array.isArray(p) ? (p as DataPipelineSpec) : null;
  } catch {
    return null;
  }
}

/** Names the parts the file really has. The report must not claim the others were proved. */
function checkedParts(spec: DataPipelineSpec): readonly string[] {
  return [
    ...(spec.baselineSchema?.length ? ["schema"] : []),
    ...(spec.lineage?.length ? ["lineage"] : []),
    ...(spec.metrics ? ["metrics"] : []),
  ];
}

function emitDataFail(io: DataCliIO, json: boolean, msg: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "data-pipeline-report-1", passed: false, error: msg })
      : `data verify [FAIL]: ${msg}`,
  );
  return 2;
}

async function runCustomDataFileCheck(
  file: string,
  ws: WorkspaceStore,
  json: boolean,
  io: DataCliIO,
): Promise<number> {
  const spec = await parseDataSpec(file, ws);
  const checked = spec ? checkedParts(spec) : [];
  if (!spec || checked.length === 0) {
    return emitDataFail(io, json, `${file}: no readable baselineSchema, lineage or metrics`);
  }
  const schema = checkSchemaEvolution(spec.baselineSchema ?? [], spec.nextSchema ?? []);
  const ifc = auditColumnIfcFlow(spec.lineage ?? []);
  const [z3Ifc, z3Inv] = await Promise.all([
    runZ3(ws, ifc.smt2),
    spec.metrics
      ? runZ3(ws, compileDataInvariantSmt(spec.metrics))
      : Promise.resolve({ proved: true, verdict: "PROVED_UNSAT" as const, detail: "no metrics" }),
  ]);
  const passed = schema.compatible && ifc.passed && z3Ifc.proved && z3Inv.proved;
  if (passed) await bumpV16DataTelemetry(ws);
  const report = {
    schema: "data-pipeline-report-1",
    mode: "file",
    file,
    passed,
    checked,
    schemaCompatible: checked.includes("schema") ? schema.compatible : null,
    schemaViolations: schema.violations,
    piiIfcProved: checked.includes("lineage") ? z3Ifc.proved : null,
    ifcViolations: ifc.violations,
    invariantsProved: spec.metrics ? z3Inv.proved : null,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `data verify [${wordFor(passed, "PASS", "FAIL")}]: file=${file} checked=${checked.join(",")} violations=${schema.violations.length + ifc.violations.length}`,
  );
  return passed ? 0 : 2;
}

async function runDataDemo(
  ws: WorkspaceStore,
  durability: Durability,
  json: boolean,
  io: DataCliIO,
): Promise<number> {
  const { schema, z3SafeIfc, z3LeakIfc, z3Invariants, backfill } = await runDemoDataChecks(
    ws,
    durability,
  );
  const passed =
    schema.compatible &&
    z3SafeIfc.proved &&
    z3LeakIfc.verdict === "COUNTEREXAMPLE_SAT" &&
    z3Invariants.proved &&
    backfill.loaded &&
    backfill.idempotentReplay &&
    backfill.staleFenceRejected;
  const report = {
    schema: "data-pipeline-report-1",
    passed,
    schemaCompatible: schema.compatible,
    piiIfcProved: z3SafeIfc.proved,
    piiLeakCaught: z3LeakIfc.verdict === "COUNTEREXAMPLE_SAT",
    invariantsProved: z3Invariants.proved,
    fencedBackfill: backfill,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `data [${wordFor(passed, "PASS", "FAIL")}]: schema=${schema.compatible} piiIfc=${z3SafeIfc.verdict} leakCaught=${report.piiLeakCaught} invariants=${z3Invariants.verdict} fenced=${backfill.staleFenceRejected}`,
  );
  return passed ? 0 : 2;
}

export async function runDataCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  durability: Durability,
  io: DataCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright data <verify [--file pipeline.json]|ifc|shadow|backfill|demo> [--json]",
    );
    return 0;
  }
  const file = flagVal(args, "--file");
  if (file) return runCustomDataFileCheck(file, ws, json, io);
  const refused = refuseWithoutInput(args, "data", "--file pipeline.json", io);
  if (refused !== null) return refused;
  return runDataDemo(ws, durability, json, io);
}
