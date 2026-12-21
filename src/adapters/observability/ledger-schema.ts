import { z } from "zod";
import {
  LEDGER_ENTRY_TYPES,
  type LedgerEntry,
  type LedgerEntryType,
  validateRunId,
} from "../../contexts/observability";
import type { DurabilityError } from "../../shared/kernel/durability";
import { err, ok, type Result } from "../../shared/kernel/result";

const LedgerEntryTypeSchema = z.enum(LEDGER_ENTRY_TYPES);

const LedgerRowSchema = z.object({
  runId: z.string().min(1),
  seq: z.number().int().positive(),
  type: LedgerEntryTypeSchema,
  at: z.string().min(10),
  data: z.record(z.string(), z.unknown()),
});

const ToolCallDataSchema = z.object({
  tool: z.string().min(1),
  argsHash: z.string().regex(/^[a-f0-9]{64}$/i, "argsHash must be a SHA-256 hex digest"),
  ok: z.boolean(),
});

/** Validates a raw payload for type-specific invariants (e.g. `tool_call` stores `argsHash`, never raw `args`). */
export function validateLedgerPayload(
  type: LedgerEntryType,
  data: Readonly<Record<string, unknown>>,
): Result<Readonly<Record<string, unknown>>, DurabilityError> {
  if (type === "tool_call") {
    if ("args" in data || "rawArgs" in data) {
      return err({
        kind: "failed",
        message: "tool_call ledger entries must store argsHash (SHA-256), never raw args",
      });
    }
    const parsed = ToolCallDataSchema.safeParse(data);
    if (!parsed.success) {
      return err({
        kind: "failed",
        message: `Invalid tool_call payload: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
      });
    }
  }
  return ok(data);
}

/** Parses and validates one persisted ledger JSON object using Zod. Fails closed on malformed rows. */
export function parseLedgerRecord(raw: unknown): Result<LedgerEntry, DurabilityError> {
  const parsed = LedgerRowSchema.safeParse(raw);
  if (!parsed.success) {
    return err({
      kind: "failed",
      message: `Corrupt ledger entry: ${parsed.error.issues[0]?.message ?? "invalid schema"}`,
    });
  }
  const idCheck = validateRunId(parsed.data.runId);
  if (!idCheck.ok) {
    return err({ kind: "failed", message: idCheck.error.message });
  }
  const payloadCheck = validateLedgerPayload(parsed.data.type, parsed.data.data);
  if (!payloadCheck.ok) return payloadCheck;
  return ok({
    runId: parsed.data.runId,
    seq: parsed.data.seq,
    type: parsed.data.type,
    at: parsed.data.at,
    data: parsed.data.data,
  });
}

/** Parses one NDJSON archive line with Zod validation; fails closed on syntax or schema errors. */
export function parseLedgerJsonLine(line: string): Result<LedgerEntry, DurabilityError> {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch (cause) {
    return err({ kind: "failed", message: `Corrupt ledger line: ${String(cause)}` });
  }
  return parseLedgerRecord(raw);
}
