import type { FileReader } from "../../../shared/kernel/ports";
import {
  assessProgress,
  DEFAULT_PROGRESS_POLICY,
  type ProgressVerdict,
  parseSnapshots,
} from "../domain/progress";

export type AssessResult =
  | { readonly ok: true; readonly verdict: ProgressVerdict; readonly iterations: number }
  | { readonly ok: false; readonly reason: string };

/** Reads a history file and returns the verdict. Any read or parse failure is `ok: false`. */
export async function assessHistoryFile(files: FileReader, path: string): Promise<AssessResult> {
  const text = await files.readText(path);
  if (!text.ok) return { ok: false, reason: `cannot read history: ${text.error.message}` };
  let json: unknown;
  try {
    json = JSON.parse(text.value);
  } catch {
    return { ok: false, reason: "history is not JSON" };
  }
  const parsed = parseSnapshots(json);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  return {
    ok: true,
    verdict: assessProgress(parsed.snapshots, DEFAULT_PROGRESS_POLICY),
    iterations: parsed.snapshots.length,
  };
}
