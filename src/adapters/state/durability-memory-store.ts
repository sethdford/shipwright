import {
  extractLessonFromFeedback,
  type FactoryLesson,
  mergeFactoryLessons,
  type PostMergeFeedback,
  retrieveRelevantLessons,
} from "../../contexts/learning";
import type { Durability } from "../../shared/kernel/durability";
import { withStateLease } from "./state-lease";

const LESSONS_RUN_ID = "learning:lessons";

/**
 * Durable post-merge lesson store backed by `Durability` `RunJournal` (ADR-0005, F5).
 * Works identically on M1 local SQLite and M3 shared PostgreSQL with zero ad-hoc JSON files.
 */
export class DurabilityMemoryStore {
  constructor(
    private readonly durability: Durability,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async recordFeedback(feedback: PostMergeFeedback): Promise<FactoryLesson> {
    const lesson = extractLessonFromFeedback(feedback);
    const res = await withStateLease(this.durability, LESSONS_RUN_ID, async (fence) => {
      const appended = await this.durability.journal.append(fence, {
        type: "learning.lesson",
        at: this.now(),
        data: lesson as unknown as Readonly<Record<string, unknown>>,
      });
      if (!appended.ok) {
        return {
          ok: false as const,
          error: {
            kind:
              appended.error.kind === "transient" ? ("transient" as const) : ("failed" as const),
            message: appended.error.message,
          },
        };
      }
      return appended;
    });
    if (!res.ok) throw new Error(res.error.message);
    return lesson;
  }

  async listLessons(): Promise<readonly FactoryLesson[]> {
    const entries = await this.durability.journal.read(LESSONS_RUN_ID);
    if (!entries.ok) throw new Error(entries.error.message);
    let merged: readonly FactoryLesson[] = [];
    for (const entry of entries.value) {
      if (entry.type !== "learning.lesson") continue;
      merged = mergeFactoryLessons(merged, entry.data as unknown as FactoryLesson);
    }
    return merged;
  }

  async recallForIssue(
    targetPaths: readonly string[],
    labels: readonly string[],
    maxLessons = 5,
  ): Promise<readonly FactoryLesson[]> {
    const all = await this.listLessons();
    return retrieveRelevantLessons(all, targetPaths, labels, maxLessons);
  }
}
