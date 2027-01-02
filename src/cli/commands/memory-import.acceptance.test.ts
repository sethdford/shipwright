import { describe, expect, test } from "bun:test";
import {
  emptyRepoMemory,
  type MemoryCliPort,
  type RepoMemorySnapshot,
} from "../../contexts/learning";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { memoryCommand } from "./memory";

const EMPTY = emptyRepoMemory("abc123456789", "test-org/test-repo");
const SEEN = { weight: 1, timestamp: 1700000000 };
const FIXES = { times_fix_applied: 2, times_fix_resolved: 1, fix_effectiveness_rate: 50 };
const FULL: RepoMemorySnapshot = {
  ...EMPTY,
  patterns: {
    project: { type: "node", framework: "express", test_runner: "jest", language: "javascript" },
    conventions: { import_style: "esm" },
  },
  failures: [
    {
      pattern: "p",
      stage: "build",
      category: "general",
      seen_count: 3,
      last_seen: "",
      ...FIXES,
      ...SEEN,
    },
  ],
  decisions: [{ type: "auth", summary: "Sessions end", ts: "2026-01-01T00:00:00Z", ...SEEN }],
  metrics: { lead_time: "120" },
};
const NOT_EXPORTS = ['{"a":1}', "[]", "{}", '"text"', "5"];

function setup(start: RepoMemorySnapshot) {
  let repo = start;
  let saves = 0;
  let file = "";
  const save = async () => {
    saves++;
    return ok(undefined);
  };
  const memory = {
    repoIdentity: async () => ({ repoHash: repo.repo_hash, repoName: repo.repo_name }),
    loadRepoMemory: async () => repo,
    saveRepoMemory: async (next: RepoMemorySnapshot) => {
      repo = next;
      return save();
    },
    loadGlobalMemory: async () => ({ common_patterns: [] }),
    saveGlobalMemory: save,
    clearRepoMemory: save,
    listFactoryLessons: async () => [],
    readTextFile: async () => ok(file),
    now: () => new Date("2026-03-01T12:00:00Z"),
  } as unknown as MemoryCliPort;
  const run = async (...args: string[]) => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { memory });
    const code = await memoryCommand.run(args, ctx);
    return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
  };
  const importText = (text: string) => {
    file = text;
    return run("import", "x.json");
  };
  return { run, importText, repo: () => repo, saves: () => saves };
}

async function expectRefused(memory: ReturnType<typeof setup>, text: string) {
  const before = structuredClone(memory.repo());
  const saves = memory.saves();
  const got = await memory.importText(text);
  expect({ text, refused: got.code !== 0 }).toEqual({ text, refused: true });
  expect(got.err).toMatch(/memory export/i);
  expect(got.out).not.toContain("Imported memory");
  expect(memory.saves()).toBe(saves);
  expect(memory.repo()).toEqual(before);
}

describe("memory import", () => {
  test("AC-1: refuses a JSON file that is no memory export and changes nothing", async () => {
    for (const text of NOT_EXPORTS) await expectRefused(setup(FULL), text);
  });

  test("AC-2: imports an export as before, and a later non-export does not touch it", async () => {
    for (const source of [FULL, EMPTY]) {
      const exported = await setup(source).run("export");
      const target = setup(EMPTY);
      const got = await target.importText(exported.out);
      expect(got.code).toBe(0);
      expect(got.out).toContain("Imported memory from x.json");
      expect(target.repo()).toEqual({ ...source, updated_at: "2026-03-01T12:00:00Z" });
      for (const text of NOT_EXPORTS.slice(0, 2)) await expectRefused(target, text);
    }
  });
});
