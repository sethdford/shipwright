import { MAX_DIFF_CHARS } from "./proof-receipt";

const FILE_HEADER = /^diff --git a\/.+ b\/(.+)$/gm;

/**
 * Names what a reviewer cannot see when the diff is longer than a prompt may hold. Without it a
 * large change was approved on its first part, and nobody knew that the rest had not been read.
 */
export function cutDiffNote(diff: string, changedFiles: readonly string[]): string {
  if (diff.length < MAX_DIFF_CHARS) return "";
  // The last file in the text is the one that was cut.
  const whole = new Set([...diff.matchAll(FILE_HEADER)].map((m) => m[1]).slice(0, -1));
  const missing = changedFiles.filter((f) => !whole.has(f));
  const list = missing.length > 0 ? missing.map((f) => `- ${f}`).join("\n") : "- (unknown)";
  return `The diff above is cut after ${MAX_DIFF_CHARS} characters. These changed files are not in it, or only in part. Read them before you give a verdict:\n${list}`;
}
