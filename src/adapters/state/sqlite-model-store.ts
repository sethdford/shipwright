import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { MODEL_SCHEMA, type ModelStore, type RepoModel } from "../../contexts/intelligence";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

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

/** Every checkout has a model of its own, and most checkouts are temporary. */
const MODELS_KEPT = 8;

/**
 * The repository world model cache (ADR-0016): the newest model of the last few checkouts. It has a
 * file of its own, because the run journal keeps every entry forever and a model of a large
 * repository takes megabytes. A missing, corrupt or older entry reads as no model, so the next
 * refresh rebuilds it.
 */
export class SqliteModelStore implements ModelStore {
  constructor(private readonly path: string) {}

  private use<T>(work: (db: Database) => T): T {
    mkdirSync(dirname(this.path), { recursive: true });
    const db = new Database(this.path, { create: true });
    try {
      db.run("PRAGMA busy_timeout = 5000");
      db.run(
        "CREATE TABLE IF NOT EXISTS models (seq INTEGER PRIMARY KEY AUTOINCREMENT, root TEXT NOT NULL UNIQUE, data TEXT NOT NULL)",
      );
      return work(db);
    } finally {
      db.close();
    }
  }

  async load(root: string): Promise<RepoModel | undefined> {
    try {
      const row = this.use((db) =>
        db.query<{ data: string }, [string]>("SELECT data FROM models WHERE root = ?").get(root),
      );
      const parsed = modelSchema.safeParse(row ? JSON.parse(row.data) : null);
      return parsed.success && parsed.data.root === root ? (parsed.data as RepoModel) : undefined;
    } catch {
      return undefined;
    }
  }

  async save(model: RepoModel): Promise<Result<void, AdapterError>> {
    try {
      this.use((db) =>
        db.transaction(() => {
          // A replaced row gets a new seq, so the highest ones are the models saved last.
          db.run("INSERT OR REPLACE INTO models (root, data) VALUES (?, ?)", [
            model.root,
            JSON.stringify(model),
          ]);
          db.run(
            "DELETE FROM models WHERE seq NOT IN (SELECT seq FROM models ORDER BY seq DESC LIMIT ?)",
            [MODELS_KEPT],
          );
        })(),
      );
      return ok(undefined);
    } catch (cause) {
      return err({ kind: "failed", message: String(cause) });
    }
  }
}
