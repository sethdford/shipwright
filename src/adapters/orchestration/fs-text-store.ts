import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { OrchestrationFsPort } from "../../contexts/orchestration";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

/**
 * Generic plain-text & directory filesystem adapter for orchestration commands.
 * Serialization lives in pure domain modules; durable run events live in SQLite `Durability`.
 */
export class FsOrchestrationStore implements OrchestrationFsPort {
  constructor(private readonly homeDir: string) {}

  exists(path: string): boolean {
    return existsSync(path);
  }

  isDir(path: string): boolean {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  }

  readText(path: string): Result<string, AdapterError> {
    try {
      if (!existsSync(path)) return err({ kind: "not_found", message: `not found: ${path}` });
      return ok(readFileSync(path, "utf8"));
    } catch (cause) {
      return err({ kind: "failed", message: `read ${path}: ${String(cause)}` });
    }
  }

  writeText(path: string, content: string): Result<void, AdapterError> {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, "utf8");
      return ok(undefined);
    } catch (cause) {
      return err({ kind: "failed", message: `write ${path}: ${String(cause)}` });
    }
  }

  appendText(path: string, content: string): Result<void, AdapterError> {
    try {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, content, "utf8");
      return ok(undefined);
    } catch (cause) {
      return err({ kind: "failed", message: `append ${path}: ${String(cause)}` });
    }
  }

  removeFile(path: string): Result<void, AdapterError> {
    try {
      if (existsSync(path)) unlinkSync(path);
      return ok(undefined);
    } catch (cause) {
      return err({ kind: "failed", message: `remove ${path}: ${String(cause)}` });
    }
  }

  listDir(dir: string): readonly string[] {
    try {
      if (!existsSync(dir)) return [];
      return readdirSync(dir);
    } catch {
      return [];
    }
  }

  mkdirp(dir: string): void {
    mkdirSync(dir, { recursive: true });
  }

  expandHome(path: string): string {
    if (path === "~") return this.homeDir;
    return path.startsWith("~/") ? join(this.homeDir, path.slice(2)) : path;
  }

  basename(path: string): string {
    return basename(path);
  }

  dirname(path: string): string {
    return dirname(path);
  }

  join(...parts: string[]): string {
    return join(...parts);
  }
}
