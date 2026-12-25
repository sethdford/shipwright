/** What the memory of a repository holds, as the web dashboard shows it (F2). */
import type { FailureMemoryEntry } from "../domain/memory";
import { foldLessons } from "../domain/run-lessons";
import type { MemoryCliPort } from "../ports";

const patternOf = (f: FailureMemoryEntry) => ({
  pattern: f.pattern,
  frequency: f.seen_count,
  root_cause: "",
  fix: f.fix ?? "",
});

export async function memoryView(port: MemoryCliPort) {
  const [snap, everywhere, records] = await Promise.all([
    port.repoIdentity().then((id) => port.loadRepoMemory(id)),
    port.loadGlobalMemory(),
    port.runLessonRecords(),
  ]);
  const learned = foldLessons(records).map((l) => ({
    pattern: `${l.stage}: ${l.symptom}`,
    frequency: l.repairs + l.recurred,
    ...{ root_cause: "", fix: l.fix },
  }));
  return {
    patterns: [...learned, ...snap.failures.map(patternOf)],
    decisions: snap.decisions.map((d) => ({ ts: d.ts, action: d.type, outcome: d.summary })),
    learnings: everywhere.common_patterns.map((f) => ({
      category: f.category,
      content: f.fix ? `${f.pattern} (fix: ${f.fix})` : f.pattern,
      ts: f.last_seen,
    })),
  };
}
