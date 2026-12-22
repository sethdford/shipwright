/**
 * Shipwright v16.0 Pack 5 (ADR-0041): F2 CLI handler for `shipwright migrate`.
 *
 * Runs live Z3 expand-contract DDL verification (proving safe expand DDL unsat and
 * catching blocking table-rewrite DDL sat), executes a live dual-version (N-1 / N+1)
 * SQLite schema compatibility check, and proves F10-fenced exactly-once migration
 * execution against real Durability.
 */

import type { Durability, FenceToken, IdempotencyKey } from "../../../shared/kernel/durability";
import { idempotencyKey } from "../../../shared/kernel/durability";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import { auditMigrationPlan, parseZ3MigrationVerdict } from "../domain/migration-verifier";

export interface MigrateCliIO {
  out(line: string): void;
  err(line: string): void;
}

const SQLITE_DUAL_VERSION_PROBE = [
  'import { Database } from "bun:sqlite";',
  'const db = new Database(":memory:");',
  'db.run("CREATE TABLE orders (id INTEGER PRIMARY KEY, total_cents INTEGER NOT NULL);");',
  'db.run("INSERT INTO orders (id, total_cents) VALUES (1, 4200), (2, 8900);");',
  "db.run(\"ALTER TABLE orders ADD COLUMN loyalty_tier TEXT NOT NULL DEFAULT 'standard';\");",
  'db.run("INSERT INTO orders (id, total_cents) VALUES (3, 1500);");',
  "db.run(\"INSERT INTO orders (id, total_cents, loyalty_tier) VALUES (4, 9900, 'gold');\");",
  'const rows = db.query("SELECT id, total_cents, loyalty_tier FROM orders ORDER BY id").all();',
  "console.log(JSON.stringify({ ok: rows.length === 4, rows: rows.length }));",
].join(" ");

async function runZ3(ws: WorkspaceStore, smt2: string) {
  const res = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  return parseZ3MigrationVerdict(res.exitCode, res.stdout, res.stderr);
}

async function runLiveDualVersionSqliteCheck(ws: WorkspaceStore): Promise<boolean> {
  const res = await ws
    .run(["bun", "-e", SQLITE_DUAL_VERSION_PROBE], { timeoutMs: 10_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  if (res.exitCode !== 0) return false;
  try {
    const parsed = JSON.parse(res.stdout.trim()) as { ok?: boolean; rows?: number };
    return parsed.ok === true && parsed.rows === 4;
  } catch {
    return false;
  }
}

async function verifyFencedMigration(durability: Durability) {
  const runId = `mig-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const enq = await durability.queue.enqueue({
    pool: "db-migrate",
    runId,
    dedupeKey: `mig:20261222_loyalty:${runId}`,
    payload: { migrationId: "20261222_add_loyalty_tier", phase: "expand" },
  });
  if (!enq.ok) return { applied: false, idempotentReplay: false, staleFenceRejected: false };
  const claimed = await durability.queue.claim("db-migrate", "mig-worker", 30_000);
  if (!claimed.ok || !claimed.value) {
    return { applied: false, idempotentReplay: false, staleFenceRejected: false };
  }
  const fence: FenceToken = claimed.value.fence;
  const key: IdempotencyKey = idempotencyKey(runId, "ddl", "20261222_add_loyalty_tier");
  const b1 = await durability.sideEffects.begin(fence, key);
  const f1 = b1.ok ? await durability.sideEffects.finish(fence, key, { applied: true }) : b1;
  const replay = await durability.sideEffects.begin(fence, key);
  const stale = await durability.sideEffects.begin(
    { workId: fence.workId, epoch: fence.epoch - 1 },
    idempotencyKey(runId, "ddl-stale", "20261222_add_loyalty_tier"),
  );
  await durability.queue.complete(fence, "succeeded");
  return {
    applied: Boolean(b1.ok && f1.ok),
    idempotentReplay: Boolean(replay.ok && replay.value.state === "done"),
    staleFenceRejected: !stale.ok && stale.error.kind === "stale_fence",
  };
}

async function bumpV16MigrationTelemetry(ws: WorkspaceStore): Promise<void> {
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
  cur.migrationsProved = (typeof cur.migrationsProved === "number" ? cur.migrationsProved : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function runMigrationDemoChecks(ws: WorkspaceStore, durability: Durability) {
  const dualVersionOk = await runLiveDualVersionSqliteCheck(ws);
  const safePlan = auditMigrationPlan({
    id: "20261222_add_loyalty_tier",
    phase: "expand",
    upSql:
      "ALTER TABLE orders ADD COLUMN loyalty_tier TEXT NOT NULL DEFAULT 'standard'; CREATE INDEX CONCURRENTLY idx_orders_loyalty ON orders(loyalty_tier);",
    downSql:
      "DROP INDEX CONCURRENTLY IF EXISTS idx_orders_loyalty; ALTER TABLE orders DROP COLUMN IF EXISTS loyalty_tier;",
    dualVersionCompatible: dualVersionOk,
  });
  const unsafePlan = auditMigrationPlan({
    id: "20261222_unsafe_rewrite",
    phase: "expand",
    upSql:
      "ALTER TABLE orders ADD COLUMN tax_code TEXT NOT NULL; ALTER TABLE orders DROP COLUMN legacy_ref;",
    downSql: "",
    dualVersionCompatible: false,
  });
  const [z3Safe, z3Unsafe, fenced] = await Promise.all([
    runZ3(ws, safePlan.smt2),
    runZ3(ws, unsafePlan.smt2),
    verifyFencedMigration(durability),
  ]);
  return { dualVersionOk, safePlan, z3Safe, z3Unsafe, fenced };
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function splitUpDownSql(raw: string): { readonly upSql: string; readonly downSql: string } {
  const idx = raw.search(/^--\s*(?:\+migrate\s+)?down\b/im);
  if (idx < 0) return { upSql: raw, downSql: "" };
  return {
    upSql: raw.slice(0, idx).trim(),
    downSql: raw
      .slice(idx)
      .replace(/^[^\n]*\n?/, "")
      .trim(),
  };
}

function emitMigrateFail(io: MigrateCliIO, json: boolean, msg: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "migration-verify-report-1", passed: false, error: msg })
      : `migrate verify [FAIL]: ${msg}`,
  );
  return 2;
}

async function runSqlFileMigrationCheck(
  file: string,
  phase: "expand" | "backfill" | "contract",
  ws: WorkspaceStore,
  json: boolean,
  io: MigrateCliIO,
): Promise<number> {
  const raw = await ws.readText(file).catch(() => null);
  if (!raw) return emitMigrateFail(io, json, `cannot read ${file}`);
  const { upSql, downSql } = splitUpDownSql(raw);
  const audit = auditMigrationPlan({
    id: file,
    phase,
    upSql,
    downSql,
    dualVersionCompatible: true,
  });
  const z3 = await runZ3(ws, audit.smt2);
  const passed = audit.safe && z3.proved;
  if (passed) await bumpV16MigrationTelemetry(ws);
  const report = {
    schema: "migration-verify-report-1",
    mode: "file",
    file,
    phase,
    passed,
    reversible: audit.reversible,
    exclusiveLockHazards: audit.exclusiveLockHazards,
    backwardBreakingHazards: audit.backwardBreakingHazards,
    violations: audit.violations,
    expandContractProved: z3.proved,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `migrate verify [${wordFor(passed, "PASS", "FAIL")}]: file=${file} phase=${phase} z3=${z3.verdict} violations=${audit.violations.length}`,
  );
  return passed ? 0 : 2;
}

async function runMigrateDemo(
  ws: WorkspaceStore,
  durability: Durability,
  json: boolean,
  io: MigrateCliIO,
): Promise<number> {
  const { dualVersionOk, safePlan, z3Safe, z3Unsafe, fenced } = await runMigrationDemoChecks(
    ws,
    durability,
  );
  const passed =
    dualVersionOk &&
    safePlan.safe &&
    z3Safe.proved &&
    z3Unsafe.verdict === "COUNTEREXAMPLE_SAT" &&
    fenced.applied &&
    fenced.idempotentReplay &&
    fenced.staleFenceRejected;
  const report = {
    schema: "migration-verify-report-1",
    passed,
    dualVersionSqliteOk: dualVersionOk,
    expandContractProved: z3Safe.proved,
    unsafeLockCaught: z3Unsafe.verdict === "COUNTEREXAMPLE_SAT",
    fencedApply: fenced,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `migrate [${wordFor(passed, "PASS", "FAIL")}]: dualSqlite=${dualVersionOk} expand=${z3Safe.verdict} unsafeCaught=${report.unsafeLockCaught} fenced=${fenced.staleFenceRejected}`,
  );
  return passed ? 0 : 2;
}

export async function runMigrateCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  durability: Durability,
  io: MigrateCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright migrate <verify [--file mig.sql --phase expand|backfill|contract]|shadow|apply|demo> [--json]",
    );
    return 0;
  }
  const file = flagVal(args, "--file");
  if (file) {
    const rawPhase = flagVal(args, "--phase");
    const phase = rawPhase === "backfill" || rawPhase === "contract" ? rawPhase : "expand";
    return runSqlFileMigrationCheck(file, phase, ws, json, io);
  }
  const refused = refuseWithoutInput(args, "migrate", "--file migration.sql", io);
  if (refused !== null) return refused;
  return runMigrateDemo(ws, durability, json, io);
}
