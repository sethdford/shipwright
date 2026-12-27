/**
 * A big issue that the pipeline works off as several small ones is one try (ADR-0056): its pieces
 * fold into one line, so splitting can neither add merges to the record nor hide a stop. Pure.
 */
import { membership } from "./classify";
import type { IssueRecord, Outcome, RawIssue } from "./types";

const STUCK_LABEL = "split:stuck";
const LEFT_OVER = "The split stopped before all its pieces were done";
const SPLIT_LATER = "A person had it split after a run of the whole issue stopped";

/** The big issue did no better than its worst piece. */
const WORST_FIRST: readonly Outcome[] = [
  "stopped",
  "declined",
  "pr_open",
  "merged_by_person",
  "merged_after_restart",
  "merged_alone",
];
const ENDS_THE_SPLIT = new Set<Outcome>(["stopped", "declined", "pr_open"]);

type Verdict = Pick<IssueRecord, "outcome" | "why" | "pr">;

const RUNNING: Verdict = { outcome: "running", why: "", pr: null };

/** `lines` are the pieces that were tried, in order; `own` is a try of the whole issue before it. */
function verdict(
  parent: RawIssue,
  lines: readonly IssueRecord[],
  own: IssueRecord | undefined,
  of: number,
): Verdict {
  if ([own, ...lines].some((l) => l?.outcome === "running")) return RUNNING;
  const worst = WORST_FIRST.flatMap((o) => lines.filter((l) => l.outcome === o))[0] as IssueRecord;
  if (!ENDS_THE_SPLIT.has(worst.outcome) && lines.length < of) {
    const goesOn = parent.open && !parent.labels.includes(STUCK_LABEL);
    return goesOn ? RUNNING : { outcome: "stopped", why: LEFT_OVER, pr: worst.pr };
  }
  if (worst.outcome === "merged_alone" && own)
    return { outcome: "merged_after_restart", why: SPLIT_LATER, pr: worst.pr };
  return { outcome: worst.outcome, why: worst.why, pr: worst.pr };
}

function foldOne(
  parent: RawIssue,
  lines: readonly IssueRecord[],
  own: IssueRecord | undefined,
  of: number,
): IssueRecord {
  const all = [...(own ? [own] : []), ...lines];
  const firstRunAt = all.map((l) => l.firstRunAt).sort()[0] as string;
  const costs = all.map((l) => l.costUsd);
  const sum = costs.reduce<number>((total, c) => total + (c ?? 0), 0);
  return {
    issue: parent.number,
    title: parent.title,
    ...membership(parent, firstRunAt),
    ...verdict(parent, lines, own, of),
    firstRunAt,
    runIds: all.flatMap((l) => l.runIds),
    handRestarts: all.reduce((n, l) => n + l.handRestarts, 0),
    runMinutes: all.reduce((n, l) => n + l.runMinutes, 0),
    costUsd: costs.includes(null) ? null : Math.round(sum * 100) / 100,
    pieces: lines.map((l) => l.issue),
  };
}

/** The record's lines with every split issue as one line in place of its pieces. */
export function foldSplits(
  lines: readonly IssueRecord[],
  raw: readonly RawIssue[],
): readonly IssueRecord[] {
  const line = new Map(lines.map((l) => [l.issue, l]));
  const byParent = new Map<number, RawIssue[]>();
  for (const i of raw) {
    if (!i.piece || !line.has(i.number)) continue;
    byParent.set(i.piece.parent, [...(byParent.get(i.piece.parent) ?? []), i]);
  }
  const folded = [...byParent].map(([number, pieces]) => {
    const parent = raw.find((i) => i.number === number);
    if (!parent) throw new Error(`#${number} was split, but it was not read`);
    const inOrder = pieces.sort((a, b) => (a.piece?.index ?? 0) - (b.piece?.index ?? 0));
    const tried = inOrder.map((i) => line.get(i.number) as IssueRecord);
    return foldOne(parent, tried, line.get(number), inOrder[0]?.piece?.of ?? 0);
  });
  const gone = new Set([...byParent.keys(), ...[...byParent.values()].flat().map((i) => i.number)]);
  return [...lines.filter((l) => !gone.has(l.issue)), ...folded];
}
