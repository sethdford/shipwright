import { readFile } from "node:fs/promises";
import {
  type HoldoutCorpusStore,
  type HoldoutManifest,
  parseHoldoutManifest,
} from "../../contexts/quality";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

/**
 * Read-only filesystem adapter for the holdout eval corpus manifest (W2-23, #8639).
 * Intentionally exposes NO write methods. Fails closed on missing, corrupt, or SHA-mismatched files.
 */
export class FsHoldoutCorpusStore implements HoldoutCorpusStore {
  constructor(private readonly manifestPath: string) {}

  async load(expectedCommitSha?: string): Promise<Result<HoldoutManifest, AdapterError>> {
    let text: string;
    try {
      text = await readFile(this.manifestPath, "utf8");
    } catch (e) {
      const code = (e as { code?: string }).code;
      return err({
        kind: code === "ENOENT" ? "not_found" : "failed",
        message: `${this.manifestPath}: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return err({ kind: "failed", message: `${this.manifestPath}: invalid JSON` });
    }
    const parsed = parseHoldoutManifest(json);
    if (!parsed.ok) {
      return err({ kind: "failed", message: `${this.manifestPath}: ${parsed.reason}` });
    }
    if (expectedCommitSha && parsed.value.commitSha !== expectedCommitSha) {
      return err({
        kind: "failed",
        message: `holdout commitSha mismatch: expected ${expectedCommitSha}, got ${parsed.value.commitSha}`,
      });
    }
    return ok(parsed.value);
  }
}
