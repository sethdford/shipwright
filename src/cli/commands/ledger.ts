import {
  appendLedgerEntry,
  formatLedgerRead,
  formatRunIndex,
  LEDGER_ENTRY_TYPES,
  type LedgerScope,
  listLedgerRuns,
  readRunLedger,
  validateSince,
} from "../../contexts/observability";
import { optionValue } from "../../shared/kernel/flags";
import type { Command, CommandContext } from "../command";

const usage = `USAGE
  shipwright ledger append --run-id ID --type TYPE --data JSON [--fence-epoch N] [--ledger-dir DIR] [--scope local|shared] [--json]
  shipwright ledger read --run-id ID [--after-seq N] [--ledger-dir DIR] [--require-sentinel] [--json]
  shipwright ledger list [--issue N] [--since ISO] [--limit N] [--ledger-dir DIR] [--require-sentinel] [--json]

DESCRIPTION
  Fenced, date-partitioned Run Ledger and read-only RunIndex (W2-08 / W2-09).
  Entry types: ${LEDGER_ENTRY_TYPES.join(", ")}.

EXIT CODES
  0  ok   1  ledger or validation error   2  usage error`;

function parseIntFlag(raw: string | undefined, fallback?: number): number | undefined {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) ? n : undefined;
}

function parseScopeArg(
  args: readonly string[],
  ctx: CommandContext,
): { ok: true; scope: LedgerScope | undefined } | { ok: false } {
  const raw = optionValue(args, "--scope");
  if (raw === undefined) return { ok: true, scope: undefined };
  if (raw === "local" || raw === "shared") return { ok: true, scope: raw };
  ctx.io.err(`✗ --scope must be "local" or "shared", not "${raw}"`);
  return { ok: false };
}

function resolveLedgerPorts(
  args: readonly string[],
  ctx: CommandContext,
  scope: LedgerScope | undefined,
) {
  return ctx.ledger({
    dir: optionValue(args, "--ledger-dir"),
    scope,
    requireSentinel: args.includes("--require-sentinel"),
  });
}

async function runAppend(args: readonly string[], ctx: CommandContext): Promise<number> {
  const runId = optionValue(args, "--run-id");
  const type = optionValue(args, "--type");
  const rawData = optionValue(args, "--data") ?? "{}";
  const epoch = parseIntFlag(optionValue(args, "--fence-epoch"), 1);
  if (!runId || !type || epoch === undefined) {
    ctx.io.err("✗ --run-id ID, --type TYPE, and integer --fence-epoch are required");
    return 2;
  }
  let data: Readonly<Record<string, unknown>>;
  try {
    const parsed: unknown = JSON.parse(rawData);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      ctx.io.err("✗ --data must be a JSON object");
      return 2;
    }
    data = parsed as Readonly<Record<string, unknown>>;
  } catch (cause) {
    ctx.io.err(`✗ invalid --data JSON: ${String(cause)}`);
    return 2;
  }
  const scopeArg = parseScopeArg(args, ctx);
  if (!scopeArg.ok) return 2;
  const res = await appendLedgerEntry(resolveLedgerPorts(args, ctx, scopeArg.scope), {
    fence: { workId: runId, epoch },
    type,
    at: optionValue(args, "--at"),
    data,
  });
  if (!res.ok) {
    ctx.io.err(`✗ ${res.error.message}`);
    return 1;
  }
  ctx.io.out(
    args.includes("--json")
      ? JSON.stringify(res.value)
      : `✓ appended ${res.value.type} #${res.value.seq} to run ${res.value.runId}`,
  );
  return 0;
}

async function runRead(args: readonly string[], ctx: CommandContext): Promise<number> {
  const runId = optionValue(args, "--run-id");
  if (!runId) {
    ctx.io.err("✗ --run-id ID is required");
    return 2;
  }
  const afterSeq = parseIntFlag(optionValue(args, "--after-seq"), 0);
  if (afterSeq === undefined || afterSeq < 0) {
    ctx.io.err("✗ --after-seq must be a non-negative integer");
    return 2;
  }
  const scopeArg = parseScopeArg(args, ctx);
  if (!scopeArg.ok) return 2;
  const res = await readRunLedger(resolveLedgerPorts(args, ctx, scopeArg.scope), runId, afterSeq);
  if (!res.ok) {
    ctx.io.err(`✗ ${res.error.message}`);
    return 1;
  }
  ctx.io.out(args.includes("--json") ? JSON.stringify(res.value) : formatLedgerRead(res.value));
  return 0;
}

async function runList(args: readonly string[], ctx: CommandContext): Promise<number> {
  const issue = parseIntFlag(optionValue(args, "--issue"));
  const rawLimit = optionValue(args, "--limit");
  const limit = parseIntFlag(rawLimit);
  if (rawLimit !== undefined && (limit === undefined || limit < 1)) {
    ctx.io.err(`✗ --limit must be a whole number above 0, not "${rawLimit}"`);
    return 2;
  }
  const scopeArg = parseScopeArg(args, ctx);
  if (!scopeArg.ok) return 2;
  const since = optionValue(args, "--since");
  const checked = since === undefined ? undefined : validateSince(since);
  if (checked && !checked.ok) {
    ctx.io.err(`✗ ${checked.error.message}`);
    return 2;
  }
  const res = await listLedgerRuns(resolveLedgerPorts(args, ctx, scopeArg.scope), { issue, since, limit });
  if (!res.ok) {
    ctx.io.err(`✗ ${res.error.message}`);
    return 1;
  }
  ctx.io.out(args.includes("--json") ? JSON.stringify(res.value) : formatRunIndex(res.value));
  return 0;
}

export const ledgerCommand: Command = {
  name: "ledger",
  aliases: [],
  summary: "Append to and query the fenced Run Ledger and RunIndex (W2-08 / W2-09)",
  usage,
  moreFlags: ["--at <iso>"],
  async run(args, ctx) {
    const [sub, ...rest] = args;
    if (sub === undefined || sub === "--help" || sub === "-h") {
      ctx.io.out(usage);
      return sub === undefined ? 2 : 0;
    }
    if (sub === "append") return runAppend(rest, ctx);
    if (sub === "read") return runRead(rest, ctx);
    if (sub === "list") return runList(rest, ctx);
    ctx.io.err(`✗ unknown subcommand: ${sub}`);
    return 2;
  },
};
