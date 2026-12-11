import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { TextArtifactStore } from "../../contexts/delivery";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

/**
 * Plain-text artifact store for markdown state summaries, iteration logs, and handoff docs.
 * Does not serialize JSON state (durability lives in SQLite via `Durability`).
 */
export class FsTextArtifactStore implements TextArtifactStore {
  async read(path: string): Promise<Result<string, AdapterError>> {
    try {
      if (!existsSync(path)) return err({ kind: "not_found", message: `not found: ${path}` });
      return ok(readFileSync(path, "utf8"));
    } catch (cause) {
      return err({ kind: "failed", message: `read ${path}: ${String(cause)}` });
    }
  }

  async write(path: string, content: string): Promise<Result<void, AdapterError>> {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, "utf8");
      return ok(undefined);
    } catch (cause) {
      return err({ kind: "failed", message: `write ${path}: ${String(cause)}` });
    }
  }

  async exists(path: string): Promise<boolean> {
    return existsSync(path);
  }

  async remove(path: string): Promise<Result<void, AdapterError>> {
    try {
      if (existsSync(path)) rmSync(path, { recursive: true, force: true });
      return ok(undefined);
    } catch (cause) {
      return err({ kind: "failed", message: `remove ${path}: ${String(cause)}` });
    }
  }

  async list(dir: string): Promise<Result<readonly string[], AdapterError>> {
    try {
      if (!existsSync(dir)) return ok([]);
      return ok(readdirSync(dir));
    } catch (cause) {
      return err({ kind: "failed", message: `list ${dir}: ${String(cause)}` });
    }
  }
}
