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
import { type RetroCause, renderRetroIssue } from "../domain/run-retro";

/** The retro runs once a day (shipwright-retro.yml), so this is also the daily cap. */
export const MAX_FILED_PER_RUN = 3;
/** No new retro issue while this many are open: the pipeline works off the ones it has first. */
export const MAX_OPEN_RETRO = 3;
/** Labels of a filed issue: `shipwright` queues it for the pipeline, `retro` marks where it came from. */
export const RETRO_LABELS = ["shipwright", "retro"] as const;
const POOL = "retro:file";

export interface RetroFilePorts {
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
  const enq = await ports.queue.enqueue({
    pool: POOL,
    runId: cause.id,
    dedupeKey: cause.id,
    payload: {},
  });
  if (!enq.ok && enq.error.kind !== "duplicate")
    return `not filed (${enq.error.message}): ${cause.id}`;
  const claimed = await ports.queue.claim(POOL, cause.id, 60_000);
  if (!claimed.ok || !claimed.value) return `not filed (another retro holds it): ${cause.id}`;
  const { fence } = claimed.value;
  const labels = [...RETRO_LABELS];
  const made = await ports.createIssue(fence, idempotencyKey("run-retro", cause.id), {
    title,
    body,
    labels,
  });
  await ports.queue.complete(fence, made.ok ? "succeeded" : "failed");
  if (!made.ok) return `not filed (${made.error.message}): ${cause.id}`;
  return made.value.action === "created"
    ? `filed #${made.value.issue}: ${title}`
    : `already filed: ${cause.id}`;
}

/** Files the fixable causes, most frequent first. Returns one line per cause it looked at. */
export async function fileRetroCauses(
  causes: readonly RetroCause[],
  ports: RetroFilePorts,
): Promise<string[]> {
  const lines: string[] = [];
  let filed = 0;
  for (const cause of causes.filter((c) => c.fixable)) {
    if (filed >= MAX_FILED_PER_RUN) {
      lines.push(`not filed (at most ${MAX_FILED_PER_RUN} per retro): ${cause.id}`);
      continue;
    }
    const line = await fileCause(cause, ports);
    if (line.startsWith("filed #")) filed += 1;
    lines.push(line);
  }
  return lines;
}
