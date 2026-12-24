/** What Claude found in a pull request, and how it is said on GitHub (F1). */
import { saidByShipwright } from "./pr-activity";
import type { DiffReviewResult, PrInfo } from "./pr-lifecycle";

export interface PrFinding {
  readonly severity: "blocking" | "minor";
  readonly file: string;
  /** Line in the new file; 0 when the finding is about the whole file. */
  readonly line: number;
  readonly problem: string;
  readonly fix: string;
}

export interface PrJudgement {
  readonly summary: string;
  readonly findings: readonly PrFinding[];
}

const reviewMark = (headSha: string): string => `<!-- shipwright-review-of: ${headSha} -->`;

const BLOCKING_TITLE = "**Blocking**";

export type ReviewOutcome = "clear" | "blocking";

/** What Shipwright said about this very commit before, or null when it has not reviewed it yet. */
export function earlierReview(pr: PrInfo): ReviewOutcome | null {
  if (pr.headRefOid === "") return null;
  const mark = reviewMark(pr.headRefOid);
  const said = (pr.comments ?? []).find((c) => saidByShipwright(c) && c.body?.includes(mark));
  if (!said) return null;
  return said.body?.includes(BLOCKING_TITLE) ? "blocking" : "clear";
}

export const outcomeOf = ({ findings }: PrJudgement): ReviewOutcome =>
  findings.some((f) => f.severity === "blocking") ? "blocking" : "clear";

/**
 * The model read text from outside, so what it says may carry some of that: no mention that
 * notifies people, no hidden comment, and no marker that a workflow acts on.
 */
const inert = (text: string): string =>
  text
    .replace(/<!--/g, "< !--")
    .replace(/@(?=\w)/g, "@\u200b")
    .replace(/\*\*/g, "")
    .replace(/SHIPWRIGHT-/g, "SHIPWRIGHT ")
    .replace(/\s+/g, " ")
    .trim();

function findingLine({ file, line, problem, fix }: PrFinding): string {
  const where = line > 0 ? `${file}:${line}` : file;
  const repair = fix ? ` **Fix:** ${inert(fix)}` : "";
  return `- \`${inert(where).replace(/`/g, "")}\` ${inert(problem)}${repair}`;
}

export function buildReviewComment(
  headSha: string,
  size: DiffReviewResult,
  { summary, findings }: PrJudgement,
): string {
  const section = (title: string, severity: PrFinding["severity"]) => {
    const lines = findings.filter((f) => f.severity === severity).map(findingLine);
    return lines.length > 0 ? ["", title, ...lines] : [];
  };
  return [
    `## Shipwright review of ${headSha.slice(0, 7)}`,
    "",
    inert(summary),
    ...section(BLOCKING_TITLE, "blocking"),
    ...section("**Minor**", "minor"),
    ...(findings.length === 0 ? ["", "No problems found."] : []),
    "",
    `${size.fileCount} files, +${size.lineAdditions}/-${size.lineDeletions}.`,
    ...size.warnings.map((w) => `- ${w}`),
    reviewMark(headSha),
  ].join("\n");
}
