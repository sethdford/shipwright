/** Whose pull request it is, and when somebody last worked on it (F1). */
import type { PrCommentEntry, PrInfo } from "./pr-lifecycle";

/** The mark that Shipwright's writer leaves in everything it posts. */
const OWN_MARK = "<!-- shipwright-idempotency-key:";

/** Whether Shipwright posted this comment. */
export const saidByShipwright = (comment: PrCommentEntry): boolean =>
  comment.body?.includes(OWN_MARK) === true;

/** Whether Shipwright opened the pull request. A title that says "issue" does not prove that. */
export const openedByShipwright = (pr: Pick<PrInfo, "body">): boolean => pr.body.includes(OWN_MARK);

/** When somebody last worked on the pull request. Shipwright's own comments do not count. */
export function lastWorkedOnMs(pr: PrInfo): number {
  const said = (pr.comments ?? []).filter((c) => !saidByShipwright(c));
  const times = [
    pr.createdAt,
    ...pr.commits.map((c) => c.committedDate),
    ...pr.reviews.map((r) => r.submittedAt),
    ...said.map((c) => c.createdAt),
  ].map((at) => Date.parse(at ?? ""));
  return Math.max(...times.filter(Number.isFinite));
}
