/**
 * What the reviewer is told about the locked acceptance tests (ADR-0015). They were written and
 * locked before the build, and the builder cannot change them. On #9236 the reviewer asked three
 * times for a locked test to be shortened; each rebuild could change nothing, and the run failed.
 */
import { taggedFindings } from "./review-tags";
export function lockedTestsNote(lockJson: string | null): string {
  if (!lockJson) return "";
  let paths: string[] = [];
  try {
    const lock = JSON.parse(lockJson) as { tests?: readonly { path?: unknown }[] };
    paths = (lock.tests ?? []).map((t) => t.path).filter((p): p is string => typeof p === "string");
  } catch {
    return "";
  }
  if (paths.length === 0) return "";
  return [
    "Locked acceptance tests (written and locked before the build; the builder cannot change them):",
    ...paths.map((p) => `- ${p}`),
    "Judge the implementation against them. Do not tag a finding about these files [Blocking]: a rebuild cannot change them. If one of them is wrong, tag that finding [Locked] instead; the PR then waits for a person.",
  ].join("\n");
}

/** The reviewer's findings about a locked test (tagged `[Locked]`), first line of each, at most 3. */
export function lockedTestConcerns(report: string): string[] {
  return taggedFindings(report, /\[Locked\]/)
    .map((line) =>
      line
        .replace(/^[\s*>-]+/, "")
        .trim()
        .slice(0, 300),
    )
    .filter(Boolean)
    .slice(0, 3);
}
