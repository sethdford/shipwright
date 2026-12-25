/** Finds what the memory knows about a question. Pure. */
import { buildBm25, searchBm25, tokenize } from "../../../shared/kernel/bm25";
import type { RepoMemorySnapshot } from "./memory";
import type { FactoryLesson } from "./postmortem-memory";
import type { RunLesson } from "./run-lessons";

export interface MemoryEntry {
  readonly source: "patterns" | "failures" | "decisions" | "lessons";
  readonly text: string;
  /** Unix seconds; 0 when nobody wrote it down. */
  readonly at: number;
}

export interface WeightedMemoryHit {
  readonly source: MemoryEntry["source"];
  readonly text: string;
  /** Up to 100, for the entry that matches best. */
  readonly relevance: number;
  readonly recency_weight: number;
  readonly combined_score: number;
}

export interface KnownThings {
  readonly snap: RepoMemorySnapshot;
  readonly factoryLessons: readonly FactoryLesson[];
  readonly runLessons: readonly RunLesson[];
}

const secondsOf = (iso: string): number => Math.floor(Date.parse(iso) / 1000) || 0;
const withFix = (what: string, fix?: string) => (fix ? `${what} (fix: ${fix})` : what);

/** Everything that the memory of a repository holds, as one list. */
export function memoryEntries({ snap, factoryLessons, runLessons }: KnownThings): MemoryEntry[] {
  const { project, conventions } = snap.patterns ?? {};
  const facts = Object.entries({ ...project, ...conventions }).filter(([, v]) => v);
  const about = facts.map(([name, value]) => `${name}: ${value}`).join(", ");
  return [
    ...(about ? [{ source: "patterns", text: about, at: 0 } as const] : []),
    ...snap.failures.map((f) => ({
      source: "failures" as const,
      text: withFix(`${f.category}: ${f.pattern}`, f.fix),
      at: f.timestamp,
    })),
    ...snap.decisions.map((d) => ({
      source: "decisions" as const,
      text: `${d.type}: ${d.summary}`,
      at: d.timestamp,
    })),
    ...factoryLessons.map((l) => ({
      source: "lessons" as const,
      text: withFix(`${l.areaPrefix}: ${l.symptom}`, l.preventiveRule),
      at: secondsOf(l.lastSeenAt),
    })),
    ...runLessons.map((l) => ({
      source: "lessons" as const,
      text: withFix(`${l.stage}: ${l.symptom}`, l.fix),
      at: secondsOf(l.lastSeenAt),
    })),
  ];
}

function recencyWeight(at: number, nowSec: number): number {
  const ageDays = at ? (nowSec - at) / 86_400 : 30;
  if (ageDays <= 7) return 1.5;
  if (ageDays <= 30) return 1.0;
  if (ageDays <= 90) return 0.7;
  return 0.4;
}

/**
 * The entries that share words with the question, the best and newest first. An entry that holds the
 * question as it was typed counts as a full match: `TS2322` is no word, and people search for it.
 */
export function searchMemory(
  entries: readonly MemoryEntry[],
  query: string,
  nowSec: number,
  maxResults = 5,
): readonly WeightedMemoryHit[] {
  const typed = query.trim().toLowerCase();
  if (!typed) return [];
  const index = buildBm25(entries.map((item) => ({ item, tokens: tokenize(item.text) })));
  const byWords = searchBm25(index, query, entries.length);
  const best = byWords[0]?.score ?? 1;
  const relevance = new Map(byWords.map(({ item, score }) => [item, (100 * score) / best]));
  for (const e of entries) if (e.text.toLowerCase().includes(typed)) relevance.set(e, 100);
  return [...relevance]
    .map(([{ source, text, at }, matched]) => {
      const recency_weight = recencyWeight(at, nowSec);
      const combined_score = Number((matched * recency_weight).toFixed(2));
      return { source, text, relevance: Math.round(matched), recency_weight, combined_score };
    })
    .toSorted((a, b) => b.combined_score - a.combined_score)
    .slice(0, maxResults);
}
