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
    "If they are right, but a wrong version of something the requirements ask for passes every test in this change, tag that finding [Gap], on one line, with the input and the result that is not checked. A test writer then adds a test. Do not tag a gap that another test covers, or one in something nobody asked for. Start the line with the tag, and leave the tag out when there is no gap.",
  ].join("\n");
}

const firstLines = (report: string, tag: RegExp, maxChars: number): string[] =>
  taggedFindings(report, tag)
    .map((line) =>
      line
        .replace(/^[\s*>-]+/, "")
        .trim()
        .slice(0, maxChars),
    )
    .filter(Boolean)
    .slice(0, 3);

/** The reviewer's findings about a wrong locked test (tagged `[Locked]`), first line of each, at most 3. */
export const lockedTestConcerns = (report: string): string[] =>
  firstLines(report, /\[Locked\]/, 300);

/**
 * `[Gap]` where a finding starts: at the start of a line or a sentence. In the middle of one it is talk
 * about the tag ("no untested requirement that needs a `[Gap]` tag", #9416). The other tags count
 * anywhere, because a wrong test or a fault that is missed costs more than a wait.
 */
const GAP_STARTS = /(?:^[^A-Za-z]*|[.!?:;)\u2013\u2014-][\s`*_"']+|\bbut[\s`*_"']+)\[Gap\]/;

/** What the reviewer says the locked tests leave unchecked (tagged `[Gap]`), in the same form. */
export const lockedTestGaps = (report: string): string[] => firstLines(report, GAP_STARTS, 600);
