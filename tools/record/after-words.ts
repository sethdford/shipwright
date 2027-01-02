/** The time after the merge in words, for the record and the website's page. Pure, and it imports only types. */
import type { AfterTally, MergeRecord } from "./types";

export function afterWords(t: AfterTally): string {
  if (t.atMostPercent === null)
    return `${t.merged} changes merged without a person. None is old enough to judge.`;
  return `${t.merged} changes merged without a person. ${t.judged} are old enough to judge, and ${t.bad} of them turned out bad. So at most ${t.atMostPercent}% are bad, with 95% confidence. Followed for the full ${t.days} days so far: ${t.followedToTheEnd}.`;
}

/** The record's section about the time after the merge. */
export function afterSection(record: MergeRecord): readonly string[] {
  const { after, unattended, repo } = record;
  if (!after || !unattended) return [];
  const url = `https://github.com/${repo}/pull`;
  const noted = after.merges.filter((m) => m.verdict === "bad" || m.touchedBy.length > 0);
  const link = (pr: number) => `[#${pr}](${url}/${pr})`;
  return [
    "## After the merge",
    "",
    afterWords(unattended),
    "",
    "| Kind of change | Now |",
    "| --- | --- |",
    ...(record.rights ?? []).map((r) => `| ${r.kind} | ${r.right} |`),
    "",
    "| Pull request | Result | Later changes that rewrote some of its lines |",
    "| --- | --- | --- |",
    ...noted.map(
      (m) =>
        `| ${link(m.pr)} | ${m.verdict}${m.why ? `: ${m.why}` : ""} | ${m.touchedBy.map(link).join(", ")} |`,
    ),
    "",
  ];
}
