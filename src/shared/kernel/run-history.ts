/**
 * What happened in Shipwright's runs, told once. The pipeline, the daemon and the cost ledger write
 * the run journal in their own shapes; every view (`status`, `trace`, `replay`, `otel`, `retro`, …)
 * reads it through here, so that two views cannot tell different stories about one run. Pure (F1).
 */

/** One event, in the field names that the older `events.jsonl` log uses. */
export interface RunEvent {
  readonly type: string;
  readonly ts: string;
  readonly ts_epoch: number;
  readonly run_id?: string;
  readonly issue?: number | string;
  readonly stage?: string;
  readonly result?: string;
  readonly duration_s?: number;
  readonly cost_usd?: number;
  readonly model?: string;
  readonly pipeline?: string;
  readonly goal?: string;
  readonly title?: string;
  /** The repository that the run worked on: `owner/name`, or the folder's name. */
  readonly repo?: string;
  readonly pr_url?: string;
  readonly [key: string]: unknown;
}

/** One row of the run journal, in the order in which it was written. */
export interface JournalRow {
  readonly run_id: string;
  readonly type: string;
  readonly at: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** Rows that repeat another row, or that only resume needs. */
const REPEATS = new Set(["pipeline.facts", "pipeline.cost", "cost.recorded", "pipeline.cleanup"]);
const COMPLETED = "pipeline.completed";

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const amount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

function issueOf(data: Readonly<Record<string, unknown>>): number | string | undefined {
  const raw = data.issue ?? data.issue_id ?? data.issueNumber;
  const id = text(typeof raw === "number" ? String(raw) : raw)?.replace(/^#/, "");
  return id && /^\d+$/.test(id) ? Number(id) : id;
}

function epochOf(data: Readonly<Record<string, unknown>>, at: string): number {
  const given = amount(data.ts_epoch) ?? amount(data.tsEpoch);
  if (given !== undefined) return given;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

/** Drops the fields without a value, so that `{...a, ...b}` never erases one that has a value. */
function known<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** One line of `events.jsonl`, or one journal row, with the names that every reader knows. */
export function toRunEvent(
  data: Readonly<Record<string, unknown>>,
  row?: { readonly type: string; readonly at: string },
): RunEvent | null {
  const type = row?.type ?? text(data.type);
  if (!type) return null;
  const ts = row?.at ?? text(data.ts) ?? "";
  return {
    ...data,
    ...known({
      issue: issueOf(data),
      cost_usd: amount(data.cost_usd) ?? amount(data.costUsd),
      input_tokens: amount(data.input_tokens) ?? amount(data.inputTokens),
      output_tokens: amount(data.output_tokens) ?? amount(data.outputTokens),
    }),
    type,
    ts,
    ts_epoch: epochOf(data, ts),
  };
}

/** What only the first or a repeated row of a run says, and every event of it should. */
interface RunFacts {
  /** The pipeline run that a build loop works for. */
  run_id?: string;
  issue?: number | string;
  pipeline?: string;
  model?: string;
  repo?: string;
}

function factsPerRun(rows: readonly JournalRow[]): Map<string, RunFacts> {
  const facts = new Map<string, RunFacts>();
  for (const { run_id, type, data } of rows) {
    if (type === "pipeline.started") {
      facts.set(run_id, {
        issue: issueOf(data),
        pipeline: text(data.template),
        repo: text(data.repo),
      });
    } else if (type === "loop.started" && text(data.pipeline_run)) {
      const run = String(data.pipeline_run);
      facts.set(run_id, { ...facts.get(run), run_id: run });
    } else if (type === "pipeline.cost") {
      facts.set(run_id, { ...facts.get(run_id), model: text(data.model) });
    }
  }
  return facts;
}

function stageFields(row: JournalRow, startedAt: string | undefined): Partial<RunEvent> {
  if (row.type !== "stage.completed" && row.type !== "stage.failed") return {};
  const took = (Date.parse(row.at) - Date.parse(startedAt ?? "")) / 1000;
  return {
    result: row.type === "stage.completed" ? "success" : "failure",
    ...(took >= 0 ? { duration_s: Math.round(took) } : {}),
    // The ledger's own `cost.record` rows say what the stage spent.
    cost_usd: undefined,
    costUsd: undefined,
    stage_cost_usd: amount(row.data.costUsd),
  };
}

/** Journal rows as events: each fact once, and each event with the issue and pipeline of its run. */
export function toRunEvents(rows: readonly JournalRow[]): readonly RunEvent[] {
  const facts = factsPerRun(rows);
  const lastAt = new Map<string, string>();
  const events: RunEvent[] = [];
  for (const row of rows) {
    // `issue-N` repeats what `daemon:events` says; `state:*` is a store, not a history.
    if (/^(?:issue-|state:)/.test(row.run_id) || REPEATS.has(row.type)) continue;
    const runId = text(row.data.run_id) ?? row.run_id;
    const base = toRunEvent(row.data, row);
    if (!base) continue;
    const own = facts.get(runId);
    const stage = known(stageFields(row, lastAt.get(row.run_id)));
    events.push({
      ...(own ? { run_id: runId, ...known(own) } : {}),
      ...("stage_cost_usd" in stage ? withoutCost(base) : base),
      ...stage,
    } as RunEvent);
    if (/^(?:pipeline\.started|stage\.)/.test(row.type)) lastAt.set(row.run_id, row.at);
  }
  return events;
}

function withoutCost(event: RunEvent): RunEvent {
  const { cost_usd: _cost, costUsd: _raw, ...rest } = event;
  return rest as RunEvent;
}

/** Both logs as one, oldest first. An event that both hold counts once. */
export function mergeHistories(
  log: readonly RunEvent[],
  journal: readonly RunEvent[],
): readonly RunEvent[] {
  const key = (e: RunEvent) =>
    [e.ts_epoch, e.type, e.issue ?? "", e.stage ?? "", e.agent ?? ""].join("|");
  const inLog = new Set(log.map(key));
  return [...log, ...journal.filter((e) => !inLog.has(key(e)))].sort(
    (a, b) => a.ts_epoch - b.ts_epoch,
  );
}

interface SpendRow {
  readonly type: string;
  readonly issue?: number | string;
  readonly issueId?: string;
}

const issueKey = (e: SpendRow): string => String(e.issue ?? e.issueId ?? "");

/** The events that say what was spent: the ledger's rows, and a run's own total where it has none. */
export function spendEvents<T extends SpendRow>(events: readonly T[]): readonly T[] {
  const isLedger = (e: T) => /^(?:cost\.record(?:ed)?|token\.cost)$/.test(e.type);
  // The older log names no issue in `cost.recorded`, so those rows cannot stand for one run.
  const told = events.filter((e) => isLedger(e) && (e.type === "cost.record" || issueKey(e)));
  const inLedger = new Set(told.map(issueKey));
  const isTotal = (e: T) =>
    /^pipeline[._](?:completed?|failed)$/.test(e.type) && !inLedger.has(issueKey(e));
  return events.filter((e) => isLedger(e) || isTotal(e));
}

export const totalSpend = (events: readonly RunEvent[]): number =>
  spendEvents(events).reduce((sum, e) => sum + (e.cost_usd ?? 0), 0);

/** True when the event ends a run. The older log has two names for it. */
export const endsRun = (event: RunEvent): boolean =>
  event.type === COMPLETED ||
  event.type === "pipeline_complete" ||
  event.type === "pipeline_failed";
