import { createHash } from "node:crypto";
import { z } from "zod";
import { MODEL_SCHEMA, type ModelStore, type RepoModel } from "../../contexts/intelligence";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import { appendStateEntry } from "./state-lease";

const symbolSchema = z.object({
  name: z.string(),
  kind: z.string(),
  line: z.number(),
  signature: z.string(),
  exported: z.boolean(),
  container: z.string().optional(),
  doc: z.string().optional(),
});

const fileSchema = z.object({
  path: z.string(),
  hash: z.string(),
  size: z.number(),
  mtimeMs: z.number(),
  test: z.boolean(),
  lang: z.string(),
  lines: z.number(),
  symbols: z.array(symbolSchema),
  imports: z.array(z.string()),
  refs: z.array(z.string()),
});

const modelSchema = z.object({
  schema: z.literal(MODEL_SCHEMA),
  extractor: z.number(),
  root: z.string(),
  builtAt: z.string(),
  head: z.string(),
  files: z.array(fileSchema),
  codeowners: z.string(),
  authors: z.record(
    z.string(),
    z.array(z.object({ name: z.string(), commits: z.number(), last: z.string() })),
  ),
});

export const repoModelRunId = (root: string): string =>
  `state:repo-model:${createHash("sha256").update(root).digest("hex").slice(0, 16)}`;

/**
 * The repository world model cache backed by the durability `RunJournal` (ADR-0005, ADR-0016).
 * Missing, corrupt or older-schema entries read as no model so the next refresh rebuilds it.
 */
export class DurabilityModelStore implements ModelStore {
  constructor(private readonly durability: Durability) {}

  async load(root: string): Promise<RepoModel | undefined> {
    const entries = await this.durability.journal.read(repoModelRunId(root));
    if (!entries.ok) return undefined;
    const latest = entries.value.at(-1);
    if (!latest) return undefined;
    const parsed = modelSchema.safeParse(latest.data);
    return parsed.success && parsed.data.root === root ? (parsed.data as RepoModel) : undefined;
  }

  async save(model: RepoModel): Promise<Result<void, AdapterError>> {
    return appendStateEntry(
      this.durability,
      repoModelRunId(model.root),
      "repomodel.snapshot",
      model.builtAt,
      model as unknown as Readonly<Record<string, unknown>>,
    );
  }
}
