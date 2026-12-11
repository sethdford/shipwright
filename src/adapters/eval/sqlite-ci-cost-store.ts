import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { CiCostStore, CiUsage, CostLedgerEntry } from "../../contexts/quality";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

const CiUsageSchema = z.object({
  invocationId: z.string().min(1),
  costUsd: z.number().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheCreationTokens: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  model: z.string().optional(),
});

const LedgerEntrySchema = z.object({
  invocationId: z.string().min(1),
  runId: z.string().min(1),
  atMs: z.number().nonnegative(),
  status: z.enum(["reserved", "final"]),
  costUsd: z.number().nonnegative(),
  usage: CiUsageSchema.optional(),
  policyVersion: z.string().optional(),
});

const RawUsage = z.object({
  input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
  cache_read_input_tokens: z.number().int().nonnegative().optional(),
  cache_creation_input_tokens: z.number().int().nonnegative().optional(),
});

const RawClaudeResult = z.object({
  type: z.string().optional(),
  total_cost_usd: z.number().nonnegative(),
  duration_ms: z.number().nonnegative().optional(),
  usage: RawUsage.optional(),
  model: z.string().optional(),
});

const CREATE_LEDGER_TABLE = `CREATE TABLE IF NOT EXISTS ci_cost_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payload TEXT NOT NULL CHECK (json_valid(payload))
)`;

function parseResultEvent(stdout: string): z.infer<typeof RawClaudeResult> | null {
  let latest: z.infer<typeof RawClaudeResult> | null = null;
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = RawClaudeResult.safeParse(json);
    if (!parsed.success) continue;
    if (parsed.data.type === "result" || parsed.data.type === undefined) {
      latest = parsed.data;
    }
  }
  return latest;
}

/**
 * Zod-validated parser for `claude -p --output-format json|stream-json` CI cost capture (W2-12, #8600).
 * Fails closed (returns `err`) if the output carries no valid usage/cost event.
 */
export function parseClaudeCiUsage(
  stdout: string,
  invocationId: string,
): Result<CiUsage, AdapterError> {
  if (!invocationId.trim()) {
    return err({ kind: "failed", message: "invocationId is required" });
  }
  const event = parseResultEvent(stdout);
  if (!event) {
    return err({ kind: "failed", message: "claude output contained no valid cost/usage result" });
  }
  return ok({
    invocationId,
    costUsd: event.total_cost_usd,
    inputTokens: event.usage?.input_tokens ?? 0,
    outputTokens: event.usage?.output_tokens ?? 0,
    cacheReadTokens: event.usage?.cache_read_input_tokens ?? 0,
    cacheCreationTokens: event.usage?.cache_creation_input_tokens ?? 0,
    durationMs: event.duration_ms ?? 0,
    ...(event.model ? { model: event.model } : {}),
  });
}

function parseLedgerRows(
  rows: readonly { payload: string }[],
  path: string,
): Result<CostLedgerEntry[], AdapterError> {
  const out: CostLedgerEntry[] = [];
  for (const [idx, row] of rows.entries()) {
    let json: unknown;
    try {
      json = JSON.parse(row.payload);
    } catch {
      return err({ kind: "failed", message: `${path}:row ${idx + 1}: invalid JSON` });
    }
    const parsed = LedgerEntrySchema.safeParse(json);
    if (!parsed.success) {
      return err({
        kind: "failed",
        message: `${path}:row ${idx + 1}: ${parsed.error.message}`,
      });
    }
    out.push(parsed.data);
  }
  return ok(out);
}

/**
 * SQLite-backed adapter for the W2-12 CI cost ledger (`CiCostStore`, ADR-0005 / #8814).
 * Missing DB file reports `{ entries: [], readable: false }` (restore-sentinel: fail closed).
 */
export class SqliteCiCostStore implements CiCostStore {
  constructor(private readonly dbPath: string) {}

  /** Explicitly initializes an empty readable CI cost ledger DB (preserving fail-closed missing-file semantics). */
  init(): Result<void, AdapterError> {
    let db: Database | null = null;
    try {
      mkdirSync(dirname(this.dbPath), { recursive: true });
      db = new Database(this.dbPath, { create: true });
      db.run("PRAGMA busy_timeout = 5000");
      db.run(CREATE_LEDGER_TABLE);
      return ok(undefined);
    } catch (e) {
      return err({
        kind: "failed",
        message: `${this.dbPath}: ${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      db?.close();
    }
  }

  async readAll(): Promise<
    Result<
      { readonly entries: readonly CostLedgerEntry[]; readonly readable: boolean },
      AdapterError
    >
  > {
    if (!existsSync(this.dbPath)) {
      return ok({ entries: [], readable: false });
    }
    let db: Database | null = null;
    try {
      db = new Database(this.dbPath, { readonly: true });
      const rows = db
        .query<{ payload: string }, []>("SELECT payload FROM ci_cost_ledger ORDER BY id")
        .all();
      const parsed = parseLedgerRows(rows, this.dbPath);
      if (!parsed.ok) return parsed;
      return ok({ entries: parsed.value, readable: true });
    } catch (e) {
      return err({
        kind: "failed",
        message: `${this.dbPath}: ${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      db?.close();
    }
  }

  async append(entry: CostLedgerEntry): Promise<Result<void, AdapterError>> {
    const valid = LedgerEntrySchema.safeParse(entry);
    if (!valid.success) {
      return err({ kind: "failed", message: `invalid ledger entry: ${valid.error.message}` });
    }
    let db: Database | null = null;
    try {
      mkdirSync(dirname(this.dbPath), { recursive: true });
      db = new Database(this.dbPath, { create: true });
      db.run("PRAGMA busy_timeout = 5000");
      db.run(CREATE_LEDGER_TABLE);
      db.run("INSERT INTO ci_cost_ledger (payload) VALUES (?)", [JSON.stringify(valid.data)]);
      return ok(undefined);
    } catch (e) {
      return err({
        kind: "failed",
        message: `${this.dbPath}: ${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      db?.close();
    }
  }
}
