import { describe, expect, test } from "bun:test";
import {
  extractLessonFromFeedback,
  mergeFactoryLessons,
  renderLessonsPromptSection,
  retrieveRelevantLessons,
} from "./postmortem-memory";

describe("postmortem-memory domain", () => {
  test("extracts, deduplicates, reinforces confidence, and retrieves area/label-relevant lessons", () => {
    const first = extractLessonFromFeedback({
      id: "fb-1",
      kind: "revert",
      areaPrefix: "src/adapters/durability/sqlite",
      symptom: "SQLITE_IOERR_LOCK in Linux CI",
      preventiveRule: "Use explicit BEGIN IMMEDIATE/COMMIT instead of bun:sqlite db.transaction()",
      labels: ["sqlite", "durability"],
      occurredAt: "2026-12-17T01:00:00Z",
    });
    const repeat = extractLessonFromFeedback({
      id: "fb-2",
      kind: "revert",
      areaPrefix: "src/adapters/durability/sqlite/",
      symptom: "FD leak after close()",
      preventiveRule: "use explicit BEGIN IMMEDIATE/COMMIT instead of bun:sqlite db.transaction()",
      labels: ["ci"],
      occurredAt: "2026-12-17T02:00:00Z",
    });
    const unrelated = extractLessonFromFeedback({
      id: "fb-3",
      kind: "ci_flake",
      areaPrefix: "website/docs",
      symptom: "Missing font",
      preventiveRule: "Keep fonts self-hosted",
      labels: ["docs"],
      occurredAt: "2026-12-17T02:00:00Z",
    });

    let lessons = mergeFactoryLessons([], first);
    lessons = mergeFactoryLessons(lessons, repeat);
    lessons = mergeFactoryLessons(lessons, unrelated);
    expect(lessons.length).toBe(2);
    expect(lessons[0]?.occurrences).toBe(2);
    expect(lessons[0]?.confidence).toBeGreaterThan(first.confidence);

    const recalled = retrieveRelevantLessons(
      lessons,
      ["src/adapters/durability/sqlite/schema.ts"],
      ["sqlite"],
    );
    expect(recalled.length).toBe(1);
    expect(recalled[0]?.id).toBe("fb-1");

    const prompt = renderLessonsPromptSection(recalled);
    expect(prompt).toContain("Verified Post-Merge Factory Lessons");
    expect(prompt).toContain("BEGIN IMMEDIATE/COMMIT");
    expect(prompt).toContain("×2");
  });
});
