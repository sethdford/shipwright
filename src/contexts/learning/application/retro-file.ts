/**
 * `retro runs --file`: turns the causes that stopped runs into issues the pipeline picks up
 * (ADR-0055). Every issue passes the intake gate first (cap and duplicate titles), carries the
 * cause's marker, and is written through the fenced writer with an idempotency key. At most
 * MAX_FILED_PER_RUN issues per call and MAX_OPEN_RETRO open at once, so a burst of failures cannot
 * flood the queue.
 */

import {
  type Durability,
  type FenceToken,
  type IdempotencyKey,
  idempotencyKey,
} from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import type { Result } from "../../../shared/kernel/result";
import { withWorkLease } from "../../../shared/kernel/work-lease";
import { type RetroCause, renderRetroIssue, retroIssueFacts } from "../domain/run-retro";

/** At most this many in one call, and in one day when `earlier` tells what was filed before. */
export const MAX_FILED_PER_RUN = 3;
/** No new retro issue while this many are open: the pipeline works off the ones it has first. */
export const MAX_OPEN_RETRO = 3;
/** Labels of a filed issue: `shipwright` queues it for the pipeline, `retro` marks where it came from. */
export const RETRO_LABELS = ["shipwright", "retro"] as const;
const POOL = "retro:file";

/** An issue that an earlier retro filed. */
export interface EarlierRetro {
  readonly body: string;
  readonly createdAt: string;
  /** Null while it is open. */
  readonly closedAt: string | null;
  /** Closed as "not planned": a person does not want this fixed. */
  readonly declined: boolean;
}

export interface RetroFilePorts {
  /** Every retro issue so far, open and closed; without it only the open ones are looked at (intake). */
  readonly earlier?: () => Promise<Result<readonly EarlierRetro[], AdapterError>>;
  readonly now?: () => number;
  readonly queue: Pick<Durability["queue"], "enqueue" | "claim" | "complete">;
  /** The intake gate: may automation file an issue with this title? */
  readonly intake: (
    title: string,
  ) => Promise<
    Result<{ readonly allowed: boolean; readonly duplicateOf: number | null }, AdapterError>
  >;
  readonly createIssue: (
    fence: FenceToken,
    key: IdempotencyKey,
    input: { readonly title: string; readonly body: string; readonly labels: readonly string[] },
  ) => Promise<Result<{ readonly issue: number; readonly action: string }, AdapterError>>;
}

/** What happened to one cause, as a line for the person reading the log. */
async function fileCause(cause: RetroCause, ports: RetroFilePorts): Promise<string> {
  const { title, body } = renderRetroIssue(cause);
  const gate = await ports.intake(title);
  if (!gate.ok)
    return `not filed (the intake gate could not run: ${gate.error.message}): ${cause.id}`;
  if (!gate.value.allowed) {
    const dup = gate.value.duplicateOf;
    return dup
      ? `already open as #${dup}: ${cause.id}`
      : `not filed (intake cap reached): ${cause.id}`;
  }
  const lease = { pool: POOL, runId: cause.id, dedupeKey: cause.id, workerId: cause.id };
  const held = "another retro holds it";
  const made = await withWorkLease(ports.queue, { ...lease, leaseMs: 60_000, held }, (fence) =>
    ports.createIssue(fence, idempotencyKey("run-retro", cause.id), {
      title,
      body,
      labels: [...RETRO_LABELS],
    }),
  );
  if (!made.ok) return `not filed (${made.error.message}): ${cause.id}`;
  return made.value.action === "created"
    ? `filed #${made.value.issue}: ${title}`
    : `already filed: ${cause.id}`;
}

const DAY_MS = 24 * 3_600_000;

/** Why the cause needs no issue: its runs stopped before the fix, or a person declined it. */
function settled(cause: RetroCause, earlier: readonly EarlierRetro[]): string | null {
  const same = earlier.filter((e) => retroIssueFacts(e.body)?.id === cause.id && e.closedAt);
  if (same.some((e) => e.declined)) return `declined by a person: ${cause.id}`;
  const fixed = same.some((e) => Date.parse(e.closedAt ?? "") >= cause.lastEpoch * 1000);
  return fixed ? `fixed since: ${cause.id}` : null;
}

/** Files the fixable causes, most frequent first. Returns one line per cause it looked at. */
export async function fileRetroCauses(
  causes: readonly RetroCause[],
  ports: RetroFilePorts,
): Promise<string[]> {
  const before = (await ports.earlier?.()) ?? { ok: true as const, value: [] };
  if (!before.ok) return [`not filed (cannot read earlier retro issues: ${before.error.message})`];
  const dayAgo = (ports.now?.() ?? Date.now()) - DAY_MS;
  const lines: string[] = [];
  let filed = before.value.filter((e) => Date.parse(e.createdAt) > dayAgo).length;
  for (const cause of causes.filter((c) => c.fixable)) {
    const done = settled(cause, before.value);
    if (done) {
      lines.push(done);
      continue;
    }
    if (filed >= MAX_FILED_PER_RUN) {
      lines.push(`not filed (at most ${MAX_FILED_PER_RUN} a day): ${cause.id}`);
      continue;
    }
    const line = await fileCause(cause, ports);
    if (line.startsWith("filed #")) filed += 1;
    lines.push(line);
  }
  return lines;
}
