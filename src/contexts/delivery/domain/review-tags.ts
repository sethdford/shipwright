/**
 * Review reports tag findings with `[Blocking]`, `[Critical]`, `[Locked]` or `[Gap]`. A reviewer also writes
 * the tags when it says there are none ("No [Blocking], [Critical] or [Locked] issues found."); such
 * a line is not a finding. Counting it sent a clean change back to build once (#9243).
 */
/** The line opens by saying none: "No", "None", "Zero", "0", "There are no", "I found no". */
const OPENS_WITH_NONE_RE =
  /^[\s*>#\-_`]*(?:no|none|zero|0|there (?:are|were) no|i found no|found no)\b/i;
/** ...and names the kind of finding right after a tag, in the same sentence: "No [Blocking] issues". */
const ABOUT_FINDINGS_RE =
  /^[^.:[]*\[[^\]]+\][^.:]*\b(?:issue|finding|problem|concern|blocker|gap)s?\b/i;

/** True when the line says that no finding of the tagged kinds exists. */
export function saysNoneFound(line: string): boolean {
  return OPENS_WITH_NONE_RE.test(line) && ABOUT_FINDINGS_RE.test(line);
}

/** The lines of a report that carry one of these tags and are findings, not a "none found" note. */
export function taggedFindings(report: string, tag: RegExp): string[] {
  return report.split("\n").filter((line) => tag.test(line) && !saysNoneFound(line));
}
