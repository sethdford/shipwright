/** Counts what became of the merges, and says which kinds of change may merge alone (ADR-0108). Pure. */
import {
  CHANGE_KINDS,
  FOLLOWED_DAYS,
  type FollowedMerge,
  KIND_WORDS,
  type MergeHistory,
  rightMissing,
} from "../../src/contexts/delivery";
import { upperLimit } from "../../src/shared/kernel/odds";
import type { Merged } from "./after";
import type { AfterTally, KindRight, MergeRecord } from "./types";

const DAY_MS = 86_400_000;

/** A pull request can answer several issues. It merged alone only when it did so for each of them. */
export function uniqueMerges(all: readonly Merged[]): readonly Merged[] {
  const byPull = new Map<number, Merged>();
  for (const m of all) {
    const known = byPull.get(m.pr);
    byPull.set(m.pr, known ? { ...m, alone: m.alone || known.alone } : m);
  }
  return [...byPull.values()];
}

export function tallyAfter(merges: readonly FollowedMerge[], nowMs: number): AfterTally {
  const judged = merges.filter((m) => m.verdict !== "open").length;
  const bad = merges.filter((m) => m.verdict === "bad").length;
  const over = (m: FollowedMerge) => nowMs - Date.parse(m.mergedAt) >= FOLLOWED_DAYS * DAY_MS;
  return {
    merged: merges.length,
    judged,
    bad,
    atMostPercent: judged > 0 ? Math.ceil(upperLimit(bad, judged) * 100) : null,
    followedToTheEnd: merges.filter(over).length,
    days: FOLLOWED_DAYS,
  };
}

export function withAfter(record: MergeRecord, after: MergeHistory): MergeRecord {
  const alone = after.merges.filter((m) => m.alone);
  const unattended = tallyAfter(alone, Date.parse(after.countedAt));
  return { ...record, after, unattended, rights: rightsNow(after) };
}

/** What a kind of change may do now, in words. */
export function rightsNow(history: MergeHistory): readonly KindRight[] {
  const nowMs = Date.parse(history.countedAt);
  return CHANGE_KINDS.map((kind) => ({
    kind: KIND_WORDS[kind],
    right:
      rightMissing(kind, history, nowMs).replace(`${KIND_WORDS[kind]} `, "") || "may merge alone",
  }));
}
