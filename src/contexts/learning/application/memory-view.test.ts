import { expect, test } from "bun:test";
import { emptyRepoMemory, upsertFailureEntry } from "../domain/memory";
import type { MemoryCliPort } from "../ports";
import { memoryView } from "./memory-view";

test("the dashboard sees lessons of runs, kept failures, decisions and what holds everywhere", async () => {
  const at = "2026-12-25T10:00:00Z";
  const failure = {
    pattern: "port in use",
    stage: "test",
    category: "environment",
    fix: "Use port 0",
  };
  const failures = upsertFailureEntry([], failure, at, 1);
  const decision = { type: "auth", summary: "Sessions end", ts: at, weight: 1, timestamp: 1 };
  const repair = {
    kind: "repair",
    signature: "s",
    stage: "build",
    symptom: "ENOENT",
    fix: "Create it",
  };
  const port = {
    repoIdentity: async () => ({ repoHash: "h", repoName: "acme/calc" }),
    loadRepoMemory: async () => ({
      ...emptyRepoMemory("h", "acme/calc"),
      ...{ failures, decisions: [decision] },
    }),
    loadGlobalMemory: async () => ({ common_patterns: failures }),
    runLessonRecords: async () => [{ ...repair, repo: "acme/calc", runId: "r", at, files: [] }],
  } as unknown as MemoryCliPort;
  expect(await memoryView(port)).toEqual({
    patterns: [
      { pattern: "build: ENOENT", frequency: 1, root_cause: "", fix: "Create it" },
      { pattern: "port in use", frequency: 1, root_cause: "", fix: "Use port 0" },
    ],
    decisions: [{ ts: at, action: "auth", outcome: "Sessions end" }],
    learnings: [{ category: "environment", content: "port in use (fix: Use port 0)", ts: at }],
  });
});
