/**
 * What the reviewer is told about the locked acceptance tests (ADR-0015). They were written and
 * locked before the build, and the builder cannot change them. On #9236 the reviewer asked three
 * times for a locked test to be shortened; each rebuild could change nothing, and the run failed.
 */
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
    "Judge the implementation against them. Do not request changes to these files: a blocking finding about them cannot be fixed by a rebuild. If one of them is wrong, say so without [Blocking].",
  ].join("\n");
}
