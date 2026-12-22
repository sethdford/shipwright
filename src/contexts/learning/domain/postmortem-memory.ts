import { byCodeUnit } from "../../../shared/kernel/order";
import { trimEndChars } from "../../../shared/kernel/text";

/**
 * Pure F1 Post-Merge Self-Learning Memory Brain.
 * Converts post-merge reverts, CI flakes, production incidents, and review rework into
 * deduplicated, confidence-weighted lessons injected into future planning and team sizing.
 */

export type FeedbackKind = "revert" | "ci_flake" | "production_incident" | "review_rework";

export interface PostMergeFeedback {
  readonly id: string;
  readonly kind: FeedbackKind;
  readonly areaPrefix: string;
  readonly symptom: string;
  readonly preventiveRule: string;
  readonly labels: readonly string[];
  readonly occurredAt: string;
}

export interface FactoryLesson {
  readonly id: string;
  readonly fingerprint: string;
  readonly kind: FeedbackKind;
  readonly areaPrefix: string;
  readonly symptom: string;
  readonly preventiveRule: string;
  readonly labels: readonly string[];
  readonly confidence: number;
  readonly occurrences: number;
  readonly lastSeenAt: string;
}

const KIND_BASE_CONFIDENCE: Record<FeedbackKind, number> = {
  production_incident: 0.9,
  revert: 0.85,
  review_rework: 0.7,
  ci_flake: 0.65,
};

function normalizeArea(prefix: string): string {
  return trimEndChars(prefix.trim().replace(/^\/+/, ""), "/");
}

function normalizeText(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

export function lessonFingerprint(
  kind: FeedbackKind,
  areaPrefix: string,
  preventiveRule: string,
): string {
  return `${kind}|${normalizeArea(areaPrefix).toLowerCase()}|${normalizeText(preventiveRule)}`;
}

/** Extracts a structured `FactoryLesson` from verified post-merge feedback. */
export function extractLessonFromFeedback(feedback: PostMergeFeedback): FactoryLesson {
  const area = normalizeArea(feedback.areaPrefix);
  const rule = feedback.preventiveRule.trim();
  const labels = [
    ...new Set(feedback.labels.map((l) => l.trim().toLowerCase()).filter(Boolean)),
  ].sort(byCodeUnit);
  return {
    id: feedback.id,
    fingerprint: lessonFingerprint(feedback.kind, area, rule),
    kind: feedback.kind,
    areaPrefix: area,
    symptom: feedback.symptom.trim(),
    preventiveRule: rule,
    labels,
    confidence: KIND_BASE_CONFIDENCE[feedback.kind],
    occurrences: 1,
    lastSeenAt: feedback.occurredAt,
  };
}

/** Merges a newly observed lesson into the store, reinforcing confidence on recurrence. */
export function mergeFactoryLessons(
  existing: readonly FactoryLesson[],
  incoming: FactoryLesson,
): readonly FactoryLesson[] {
  const out = [...existing];
  const idx = out.findIndex((l) => l.fingerprint === incoming.fingerprint);
  if (idx < 0) {
    out.push(incoming);
    return out;
  }
  const prev = out[idx] as FactoryLesson;
  const occurrences = prev.occurrences + incoming.occurrences;
  const boosted = Math.min(
    0.99,
    Number((prev.confidence + 0.05 * incoming.occurrences).toFixed(3)),
  );
  const mergedLabels = [...new Set([...prev.labels, ...incoming.labels])].sort(byCodeUnit);
  out[idx] = {
    ...prev,
    confidence: boosted,
    occurrences,
    labels: mergedLabels,
    lastSeenAt:
      incoming.lastSeenAt.localeCompare(prev.lastSeenAt) > 0
        ? incoming.lastSeenAt
        : prev.lastSeenAt,
  };
  return out;
}

function areaMatches(lessonArea: string, targetPaths: readonly string[]): boolean {
  if (!lessonArea) return true;
  return targetPaths.some((p) => {
    const clean = normalizeArea(p);
    return (
      clean === lessonArea ||
      clean.startsWith(`${lessonArea}/`) ||
      lessonArea.startsWith(`${clean}/`)
    );
  });
}

/** Retrieves the top context-relevant lessons for an incoming issue's target paths and labels. */
export function retrieveRelevantLessons(
  lessons: readonly FactoryLesson[],
  targetPaths: readonly string[],
  labels: readonly string[],
  maxLessons = 5,
): readonly FactoryLesson[] {
  const labelSet = new Set(labels.map((l) => l.trim().toLowerCase()));
  const scored = lessons
    .map((lesson) => {
      const pathHit = areaMatches(lesson.areaPrefix, targetPaths) ? 2.0 : 0;
      const labelHits = lesson.labels.filter((l) => labelSet.has(l)).length;
      const relevance = pathHit + labelHits * 0.75;
      const score =
        relevance > 0 ? relevance * lesson.confidence * (1 + Math.log2(lesson.occurrences)) : 0;
      return { lesson, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.lesson.lastSeenAt.localeCompare(a.lesson.lastSeenAt));
  return scored.slice(0, maxLessons).map((e) => e.lesson);
}

/** Formats retrieved lessons into a concise prompt block for `TeamPlanner` and `Plan` stages. */
export function renderLessonsPromptSection(lessons: readonly FactoryLesson[]): string {
  if (lessons.length === 0) return "";
  const lines = ["## Verified Post-Merge Factory Lessons (Do Not Repeat)"];
  for (const l of lessons) {
    lines.push(
      `- [${l.kind} · ${l.areaPrefix || "repo"} · ${Math.round(l.confidence * 100)}% conf ×${l.occurrences}] ${l.preventiveRule} (symptom: ${l.symptom})`,
    );
  }
  return `${lines.join("\n")}\n`;
}
