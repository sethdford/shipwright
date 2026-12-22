import { describe, expect, test } from "bun:test";
import {
  emptyRepoMemory,
  type GlobalMemorySnapshot,
  type MemoryCliPort,
  type RepoMemorySnapshot,
} from "../../contexts/learning";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { memoryCommand } from "./memory";

function fakeMemoryPort(): MemoryCliPort {
  let repo: RepoMemorySnapshot = emptyRepoMemory("abc123456789", "test-org/test-repo");
  let global: GlobalMemorySnapshot = { common_patterns: [] };
  return {
    repoIdentity: async () => ({ repoHash: repo.repo_hash, repoName: repo.repo_name }),
    loadRepoMemory: async () => repo,
    saveRepoMemory: async (next) => {
      repo = next;
      return ok(undefined);
    },
    clearRepoMemory: async () => {
      repo = emptyRepoMemory(repo.repo_hash, repo.repo_name);
      return ok(undefined);
    },
    loadGlobalMemory: async () => global,
    saveGlobalMemory: async (next) => {
      global = next;
      return ok(undefined);
    },
    detectProjectPatterns: async () => ({
      project: { type: "node", framework: "express", test_runner: "jest", language: "javascript" },
      conventions: { import_style: "esm" },
    }),
    readCaptureInputs: async () => ({
      stateText: "goal: Add auth",
      testLogText: "PASS tests/auth.test.js",
      reviewText: "- Missing null check",
      errorLogLines: ['{"type":"test","error":"TypeError: null"}'],
    }),
    readTextFile: async () => ok(JSON.stringify({ metrics: { lead_time: "120" } })),
    listFactoryLessons: async () => [],
    runLessonRecords: async () => [],
    now: () => new Date("2026-03-01T12:00:00Z"),
  };
}

describe("memory CLI command", () => {
  test("supports pattern, capture, inject, show, search, export, fix-outcome, metric, stats, and forget", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { memory: fakeMemoryPort() });

    expect(await memoryCommand.run(["help"], ctx)).toBe(0);
    expect(await memoryCommand.run(["bogus"], ctx)).toBe(1);

    expect(await memoryCommand.run(["pattern", "project"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("express");

    expect(await memoryCommand.run(["capture", "state.md", "artifacts"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("Captured pipeline learnings");

    expect(await memoryCommand.run(["inject", "build"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("Failure Patterns");

    expect(await memoryCommand.run(["show"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("Memory:");

    expect(await memoryCommand.run(["search", "express"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("express");

    expect(await memoryCommand.run(["export"], ctx)).toBe(0);
    expect(JSON.parse(io.outLines.at(-1) ?? "{}").repo).toBe("test-org/test-repo");

    expect(await memoryCommand.run(["fix-outcome", "TypeError", "true", "true"], ctx)).toBe(0);
    expect(await memoryCommand.run(["metric", "cfr", "5"], ctx)).toBe(0);
    expect(await memoryCommand.run(["get", "cfr"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toBe("5");

    expect(await memoryCommand.run(["stats"], ctx)).toBe(0);
    expect(await memoryCommand.run(["forget", "--all"], ctx)).toBe(0);
  });
});
