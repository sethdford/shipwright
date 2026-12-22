import { access, mkdir, open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  filterRunSummaries,
  isLedgerEntryType,
  type LedgerEntry,
  type LedgerReadResult,
  type LedgerScope,
  ledgerDatePartition,
  type RunIndexPort,
  type RunIndexQuery,
  type RunLedgerPort,
  type RunSummary,
  summarizeRun,
  validateRunId,
} from "../../contexts/observability";
import type { DurabilityError, FenceToken } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import { err, ok, type Result } from "../../shared/kernel/result";
import { parseLedgerJsonLine, validateLedgerPayload } from "./ledger-schema";

type Durable<T> = Promise<Result<T, DurabilityError>>;

const DATE_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;
const RESTORE_SENTINEL = ".restored";

export interface ArchiveRunLedgerOptions {
  /** Base directory containing `<yyyy-mm-dd>/<runId>.jsonl` partitions. */
  readonly rootDir: string;
  readonly scope?: LedgerScope;
  /** When true, missing `.restored` sentinel fails reads closed (W2-09 D4). */
  readonly requireRestoreSentinel?: boolean;
}

/**
 * Date-partitioned CI archive adapter (`<rootDir>/<yyyy-mm-dd>/<runId>.jsonl`) for `shipwright-data`
 * sync (W2-08/W2-09). Enforces `validateRunId`, Zod line validation, caller-supplied pseudo-fences,
 * and restore-sentinel fail-closed checks.
 */
export class ArchiveRunLedger implements RunLedgerPort, RunIndexPort {
  readonly scope: LedgerScope;
  private readonly rootDir: string;
  private readonly requireRestoreSentinel: boolean;

  constructor(opts: ArchiveRunLedgerOptions) {
    this.rootDir = opts.rootDir;
    this.scope = opts.scope ?? "shared";
    this.requireRestoreSentinel = opts.requireRestoreSentinel ?? false;
  }

  async append(fence: FenceToken, entry: Omit<LedgerEntry, "seq" | "runId">): Durable<LedgerEntry> {
    const fenceErr = validateCallerFence(fence);
    if (fenceErr) return err(fenceErr);
    if (!isLedgerEntryType(entry.type)) {
      return err({ kind: "failed", message: `Unsupported ledger entry type "${entry.type}"` });
    }
    const payloadOk = validateLedgerPayload(entry.type, entry.data);
    if (!payloadOk.ok) return payloadOk;

    const runId = fence.workId;
    const existing = await this.locateRunFile(runId);
    const dateRes = existing ? ok(existing.date) : ledgerDatePartition(entry.at);
    if (!dateRes.ok) {
      return err({ kind: "failed", message: dateRes.error.message });
    }
    const filePath = existing
      ? existing.filePath
      : join(this.rootDir, dateRes.value, `${runId}.jsonl`);
    const prev = existing
      ? await readArchiveFile(existing.filePath)
      : ok<readonly LedgerEntry[]>([]);
    if (!prev.ok) return prev;

    const nextSeq = (prev.value[prev.value.length - 1]?.seq ?? 0) + 1;
    const row: LedgerEntry = {
      runId,
      seq: nextSeq,
      type: entry.type,
      at: entry.at,
      data: entry.data,
    };
    await appendLineAtomic(join(this.rootDir, dateRes.value), filePath, `${JSON.stringify(row)}\n`);
    return ok(row);
  }

  async read(runId: string, afterSeq = 0): Durable<LedgerReadResult> {
    const idCheck = validateRunId(runId);
    if (!idCheck.ok) return err({ kind: "failed", message: idCheck.error.message });
    const sentinelErr = await this.checkRestoreSentinel();
    if (sentinelErr) return err(sentinelErr);

    const located = await this.locateRunFile(idCheck.value);
    if (!located) return ok({ scope: this.scope, runId: idCheck.value, entries: [] });
    const parsed = await readArchiveFile(located.filePath);
    if (!parsed.ok) return parsed;
    const filtered = parsed.value.filter((e) => e.seq > afterSeq);
    return ok({ scope: this.scope, runId: idCheck.value, entries: filtered });
  }

  async listRuns(query: RunIndexQuery = {}): Durable<readonly RunSummary[]> {
    const sentinelErr = await this.checkRestoreSentinel();
    if (sentinelErr) return err(sentinelErr);
    const files = await this.listAllRunFiles();
    const summaries: RunSummary[] = [];
    for (const f of files) {
      const parsed = await readArchiveFile(f.filePath);
      if (!parsed.ok) return parsed;
      if (parsed.value.length > 0) {
        summaries.push(summarizeRun(f.runId, this.scope, parsed.value));
      }
    }
    return ok(filterRunSummaries(summaries, query));
  }

  private async checkRestoreSentinel(): Promise<DurabilityError | null> {
    if (!this.requireRestoreSentinel) return null;
    try {
      await access(join(this.rootDir, RESTORE_SENTINEL));
      return null;
    } catch {
      return {
        kind: "failed",
        message: `Run ledger restore sentinel missing in ${this.rootDir} (unreadable, not empty)`,
      };
    }
  }

  private async listAllRunFiles(): Promise<
    readonly { runId: string; date: string; filePath: string }[]
  > {
    let entries: string[];
    try {
      entries = await readdir(this.rootDir);
    } catch {
      return [];
    }
    const out: { runId: string; date: string; filePath: string }[] = [];
    for (const dir of entries.filter((d) => DATE_DIR_RE.test(d)).sort(byCodeUnit)) {
      const dirPath = join(this.rootDir, dir);
      const files = await readdir(dirPath).catch(() => [] as string[]);
      for (const file of files.filter((f) => f.endsWith(".jsonl")).sort(byCodeUnit)) {
        const runId = file.slice(0, -".jsonl".length);
        if (validateRunId(runId).ok) {
          out.push({ runId, date: dir, filePath: join(dirPath, file) });
        }
      }
    }
    return out;
  }

  private async locateRunFile(runId: string): Promise<{ date: string; filePath: string } | null> {
    const all = await this.listAllRunFiles();
    const found = all.find((f) => f.runId === runId);
    return found ? { date: found.date, filePath: found.filePath } : null;
  }
}

function validateCallerFence(fence: FenceToken): DurabilityError | null {
  const idCheck = validateRunId(fence.workId);
  if (!idCheck.ok) return { kind: "failed", message: idCheck.error.message };
  if (!Number.isInteger(fence.epoch) || fence.epoch <= 0) {
    return {
      kind: "stale_fence",
      message: `Invalid fence epoch ${fence.epoch}: must be positive integer`,
    };
  }
  return null;
}

async function appendLineAtomic(dir: string, filePath: string, line: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const fh = await open(filePath, "a");
  try {
    await fh.write(line, null, "utf8");
  } finally {
    await fh.close();
  }
}

async function readArchiveFile(filePath: string): Durable<readonly LedgerEntry[]> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (cause) {
    return err({ kind: "failed", message: `Failed to read ledger archive: ${String(cause)}` });
  }
  const entries: LedgerEntry[] = [];
  for (const raw of content.split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const parsed = parseLedgerJsonLine(trimmed);
    if (!parsed.ok) return parsed;
    entries.push(parsed.value);
  }
  return ok(entries);
}
