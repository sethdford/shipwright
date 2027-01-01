/**
 * The right to merge without a person (ADR-0108). Every merged change is followed afterwards. A kind of change earns
 * the right with clean merges, and one merge that turned out bad takes it away until as many clean ones follow.
 */
import { isTestFile } from "../../../shared/kernel/test-path";
import { type CountedSize, isDocPath, notGenerated } from "./change-size";

/** From the least to the most risky. */
export const CHANGE_KINDS = ["docs", "tests", "small", "large"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export const KIND_WORDS: Readonly<Record<ChangeKind, string>> = {
  docs: "changes of only docs",
  tests: "changes of only tests",
  small: "code changes of up to 50 lines",
  large: "larger code changes",
};

/** Size says most about whether a merged change is repaired later, so it splits the code changes. */
const SMALL_LINES = 50;
/** Clean merges in a row that give the right, at the start and after a bad one. */
export const CLEAN_TO_EARN = 5;
/** About three in four bad merges show within this time. Before it is over, a merge proves nothing. */
export const SETTLED_DAYS = 3;
/** How long a merge is followed. */
export const FOLLOWED_DAYS = 28;
/** The record is counted every day; an older one may miss a bad merge. */
const STALE_DAYS = 7;
const DAY_MS = 86_400_000;

/** `open`: nothing bad was seen yet, and it is too early to call it clean. */
export type MergeVerdictLater = "clean" | "bad" | "open";

export interface FollowedMerge {
  readonly pr: number;
  readonly mergedAt: string;
  readonly kind: ChangeKind;
  /** The run merged it without a person. */
  readonly alone: boolean;
  /** The model that built it. */
  readonly model: string;
  readonly verdict: MergeVerdictLater;
  /** What made it bad, for a person to check. */
  readonly why: string;
  /** Later pull requests that rewrote some of its lines: a person may look at them. */
  readonly touchedBy: readonly number[];
}

export interface MergeHistory {
  readonly countedAt: string;
  /** The model that builds now. What another model merged says nothing about this one. */
  readonly model: string;
  readonly merges: readonly FollowedMerge[];
}

export function changeKind(files: readonly string[], size: CountedSize): ChangeKind {
  const counted = notGenerated(files, size);
  if (counted.every(isDocPath)) return "docs";
  if (counted.every((file) => isDocPath(file) || isTestFile(file))) return "tests";
  return size.lines <= SMALL_LINES ? "small" : "large";
}

/** A merge without a bad sign is clean once it has settled. */
export const verdictLater = (bad: string, mergedAtMs: number, nowMs: number): MergeVerdictLater => {
  if (bad) return "bad";
  return nowMs - mergedAtMs >= SETTLED_DAYS * DAY_MS ? "clean" : "open";
};

/** A clean merge also speaks for the kinds that are less risky than it. */
const asRisky = (merged: ChangeKind, kind: ChangeKind): boolean =>
  CHANGE_KINDS.indexOf(merged) >= CHANGE_KINDS.indexOf(kind);

/** Why this kind of change needs a person now, or "" when it may merge alone. */
export function rightMissing(kind: ChangeKind, history: MergeHistory, nowMs: number): string {
  const age = nowMs - Date.parse(history.countedAt);
  if (Number.isNaN(age) || age > STALE_DAYS * DAY_MS) {
    return `the merge record is older than ${STALE_DAYS} days, so a bad merge could be missing from it`;
  }
  const ours = history.merges
    .filter((m) => m.model === history.model)
    .toSorted((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
  const at = ours.findIndex((m) => m.kind === kind && m.verdict === "bad");
  const since = at < 0 ? ours : ours.slice(0, at);
  const clean = since.filter((m) => m.verdict === "clean" && asRisky(m.kind, kind)).length;
  if (clean >= CLEAN_TO_EARN) return "";
  const bad = ours[at];
  const after = bad ? ` since pull request #${bad.pr} turned out bad (${bad.why})` : "";
  return `${KIND_WORDS[kind]} have ${clean} of the ${CLEAN_TO_EARN} clean merges that they need to merge alone${after}`;
}

/** What a record file says about this repository's merges; null when it follows none of them. */
export function historyOf(text: string, repo: string): MergeHistory | null {
  const record = JSON.parse(text) as { repo?: unknown; after?: MergeHistory } | null;
  const same = String(record?.repo).toLowerCase() === repo.toLowerCase();
  return same && Array.isArray(record?.after?.merges) ? record.after : null;
}
