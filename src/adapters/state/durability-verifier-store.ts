import { z } from "zod";
import { FEATURES, type StoredVerifier, type VerifierStore } from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { durabilityFailure } from "../../shared/kernel/work-lease";
import { appendStateEntry } from "./state-lease";

export const VERIFIER_MODEL_RUN_ID = "state:verifier-model";

const nullableNumber = z.number().nullable();
const Stored = z.object({
  model: z.object({
    version: z.literal(1),
    bias: z.number(),
    weights: z.object(Object.fromEntries(FEATURES.map((f) => [f, z.number()]))),
    source: z.enum(["prior", "trained"]),
    examples: z.number().int().min(0),
    trainedAtMs: nullableNumber,
  }),
  evidence: z.object({
    examples: z.number().int().min(0),
    merged: z.number().int().min(0),
    unmerged: z.number().int().min(0),
    looAuc: nullableNumber,
    looBrier: nullableNumber,
    baseBrier: nullableNumber,
  }),
});

/** The trained merge verifier persisted in the durability `RunJournal` (ADR-0005, ADR-0012). */
export class DurabilityVerifierStore implements VerifierStore {
  constructor(private readonly durability: Durability) {}

  async load(): Promise<Result<StoredVerifier | null, AdapterError>> {
    const entries = await this.durability.journal.read(VERIFIER_MODEL_RUN_ID);
    if (!entries.ok) return err(durabilityFailure(entries.error));
    const latest = entries.value.at(-1);
    if (!latest) return ok(null);
    const parsed = Stored.safeParse(latest.data);
    if (!parsed.success) {
      return err({
        kind: "failed",
        message: `${VERIFIER_MODEL_RUN_ID}#${latest.seq} is not a verifier model`,
      });
    }
    return ok(parsed.data as StoredVerifier);
  }

  async save(v: StoredVerifier): Promise<Result<void, AdapterError>> {
    const at = new Date(v.model.trainedAtMs ?? Date.now()).toISOString();
    return appendStateEntry(
      this.durability,
      VERIFIER_MODEL_RUN_ID,
      "verifier.model",
      at,
      v as unknown as Readonly<Record<string, unknown>>,
    );
  }
}
