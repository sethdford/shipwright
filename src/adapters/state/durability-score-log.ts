import { z } from "zod";
import type { ScoreLog, ScoreRecord } from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { durabilityFailure } from "../../shared/kernel/work-lease";
import { appendStateEntry } from "./state-lease";

export const VERIFIER_SCORES_RUN_ID = "state:verifier-scores";

const unit = z.number().min(0).max(1).nullable();
const ScoreEntry = z.object({
  atMs: z.number(),
  branch: z.string().min(1),
  headSha: z.string(),
  probability: z.number().min(0).max(1),
  signals: z.object({
    ownTestsPass: z.boolean().nullable(),
    crossPassRate: unit,
    rubricScore: unit,
    criticProbability: unit,
  }),
});

/** Append-only verifier score log backed by the durability `RunJournal` (ADR-0005, ADR-0018). */
export class DurabilityScoreLog implements ScoreLog {
  constructor(private readonly durability: Durability) {}

  async all(): Promise<Result<readonly ScoreRecord[], AdapterError>> {
    const entries = await this.durability.journal.read(VERIFIER_SCORES_RUN_ID);
    if (!entries.ok) return err(durabilityFailure(entries.error));
    const out: ScoreRecord[] = [];
    for (const entry of entries.value) {
      const parsed = ScoreEntry.safeParse(entry.data);
      if (!parsed.success) {
        return err({
          kind: "failed",
          message: `${VERIFIER_SCORES_RUN_ID}#${entry.seq}: not a score record`,
        });
      }
      out.push(parsed.data);
    }
    return ok(out);
  }

  async append(record: ScoreRecord): Promise<Result<void, AdapterError>> {
    return appendStateEntry(
      this.durability,
      VERIFIER_SCORES_RUN_ID,
      "verifier.score",
      new Date(record.atMs).toISOString(),
      record as unknown as Readonly<Record<string, unknown>>,
    );
  }
}
