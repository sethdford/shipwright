/** What the pipeline decided about merging a pull request, read back from its journals (F1). */
import type { JournalEntry } from "../../../shared/kernel/durability";
import type { PrInfo } from "./pr-lifecycle";

export interface RecordedVerdict {
  readonly allowed: boolean;
  readonly reasons: readonly string[];
}

/** The pipeline runs that left their mark on the pull request. Anyone can write such a mark. */
export function runsNamedOn(pr: Pick<PrInfo, "body" | "comments">): readonly string[] {
  const texts = [pr.body, ...(pr.comments ?? []).map((c) => c.body ?? "")];
  const mark = /<!-- shipwright-idempotency-key: pipeline:((?:[^:\\\s]|\\[:\\])+):/g;
  const runs = texts.flatMap((text) => [...text.matchAll(mark)].map((m) => m[1] ?? ""));
  return [...new Set(runs.map((run) => run.replace(/\\([:\\])/g, "$1")))];
}

/**
 * The newest decision about exactly this commit of this pull request, or null. Only the journal
 * counts, so a mark that somebody else wrote can point to a run but cannot approve anything.
 */
export function verdictOn(
  pr: Pick<PrInfo, "number" | "headRefOid">,
  entries: readonly JournalEntry[],
): RecordedVerdict | null {
  const about = entries.filter(
    ({ type, data }) =>
      type === "pipeline.merge_verdict" &&
      pr.headRefOid !== "" &&
      data.pr === pr.number &&
      data.headSha === pr.headRefOid,
  );
  const last = about.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (!last) return null;
  const { allowed, reasons } = last.data;
  return {
    allowed: allowed === true,
    reasons: Array.isArray(reasons) ? reasons.map(String) : [],
  };
}
