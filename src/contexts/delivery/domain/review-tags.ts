/**
 * Review reports tag findings with `[Blocking]`, `[Critical]`, `[Locked]` or `[Gap]`. A reviewer also
 * writes the tags to say that there are none, on a line of its own (#9243) or at the end of one ("Nothing in it is
 * wrong, so there's no `[Locked]` finding.", #9248). Only such words are left out. Another tag on the
 * same line still counts.
 */
const MARKS = "[`*_\"']*";
const TAG = String.raw`${MARKS}(?:\[[A-Za-z]+\]|\b(?:blocking|critical|locked)\b)${MARKS}`;
/** One tag or a list: "[Blocking], [Critical] or [Locked]". */
const TAGS = `${TAG}(?:(?:,? (?:and|n?or) |, ?|/)${TAG})*`;
const NONE = String.raw`(?:\b(?:no|zero|0)|(?:\bnot|n't) (?:an?|(?:find|see|have) any))(?: (?:new|other|further|remaining))?`;
/** Up to four plain words, then the kind of thing: " issues", " correctness or security findings". */
const KIND = String.raw`(?: [\w-]+){0,4}? (?:issue|finding|problem|concern|blocker|gap)s?\b`;
/** "No [Blocking] issues except ..." names one after all. */
const NO_EXCEPTION = String.raw`(?!,? (?:except|other than|besides|apart from|beyond|but not|more|worse)\b)`;

const NONE_FOUND_RE = new RegExp(`${NONE} ${TAGS}${KIND}${NO_EXCEPTION}`, "gi");
/** "[Blocking]: none." */
const TAG_THEN_NONE_RE = new RegExp(
  String.raw`${TAGS}(?: (?:issues|findings))?:?${MARKS} (?:none|no findings|n/a)(?: found)?(?=[.!]|\s*$)`,
  "gi",
);

/** The line without the words that say that no finding of a tagged kind exists. */
const withoutNoneFound = (line: string): string =>
  line.replace(NONE_FOUND_RE, "").replace(TAG_THEN_NONE_RE, "");

/** The lines of a report that carry one of these tags and are findings, not a "none found" note. */
export function taggedFindings(report: string, tag: RegExp): string[] {
  return report.split("\n").filter((line) => tag.test(line) && tag.test(withoutNoneFound(line)));
}
