import { z } from "zod";
import type { RoutingLog, RoutingRecord } from "../../contexts/intelligence";
import { ISSUE_KINDS, OUTCOME_RESULTS, TIERS } from "../../contexts/intelligence";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { appendStateEntry, toAdapterError } from "./state-lease";

export const ROUTING_RUN_ID = "state:routing";

// The fields the router reads back (history joins and stats) are checked exactly; the rest of a
// decision is kept as written. An entry we cannot interpret fails the read: a history we cannot
// trust must not silently become "no history" (the same rule as the cost ledger).
const Tier = z.enum(TIERS);
const Decision = z
  .object({
    kind: z.literal("decision"),
    schema: z.literal(1),
    id: z.string().min(1),
    mode: z.enum(["shadow", "apply"]),
    inputs: z
      .object({ features: z.object({ kind: z.enum(ISSUE_KINDS) }).passthrough() })
      .passthrough(),
    difficulty: z.object({ prior: Tier, tier: Tier }).passthrough(),
  })
  .passthrough();
const Outcome = z
  .object({
    kind: z.literal("outcome"),
    schema: z.literal(1),
    decisionId: z.string().min(1),
    result: z.enum(OUTCOME_RESULTS),
    failureClass: z.string().optional(),
    costUsd: z.number().nonnegative().optional(),
    pr: z.number().int().positive().optional(),
  })
  .passthrough();
const RoutingEntry = z.discriminatedUnion("kind", [Decision, Outcome]);

/** Append-only routing log backed by the durability `RunJournal` (ADR-0005, ADR-0014). */
export class DurabilityRoutingLog implements RoutingLog {
  constructor(private readonly durability: Durability) {}

  async read(): Promise<Result<readonly RoutingRecord[], AdapterError>> {
    const entries = await this.durability.journal.read(ROUTING_RUN_ID);
    if (!entries.ok) return err(toAdapterError(entries.error));
    const out: RoutingRecord[] = [];
    for (const entry of entries.value) {
      const parsed = RoutingEntry.safeParse(entry.data);
      if (!parsed.success) {
        const why = parsed.error.issues.map((x) => `${x.path.join(".") || "(root)"}: ${x.message}`);
        return err({
          kind: "failed",
          message: `${ROUTING_RUN_ID}#${entry.seq}: ${why.join("; ")}`,
        });
      }
      out.push(parsed.data as unknown as RoutingRecord);
    }
    return ok(out);
  }

  async append(record: RoutingRecord): Promise<Result<void, AdapterError>> {
    const type = record.kind === "decision" ? "routing.decision" : "routing.outcome";
    return appendStateEntry(
      this.durability,
      ROUTING_RUN_ID,
      type,
      record.at,
      record as unknown as Readonly<Record<string, unknown>>,
    );
  }
}
