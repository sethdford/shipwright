import { describe, expect, test } from "bun:test";
import {
  emptyRepoMemory,
  type GlobalMemorySnapshot,
  type MemoryCliPort,
  type RepoMemorySnapshot,
} from "../../contexts/learning";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { memoryCommand } from "./memory";

const USAGE = { inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1 };

function fakeMemoryPort(): MemoryCliPort {
  let repo: RepoMemorySnapshot = emptyRepoMemory("abc123456789", "test-org/test-repo");
  let global: GlobalMemorySnapshot = { common_patterns: [] };
  return {
    agent: {
      decide: async () => err({ kind: "auth", message: "not signed in", usage: USAGE }),
    },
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
    readCaptureInputs: async () =>
      ok({
        stateText: "goal: Add auth",
        testLogText: "PASS tests/auth.test.js",
        reviewText: "- Missing null check",
        errorLogLines: ['{"type":"test","error":"TypeError: null"}'],
      }),
    readTextFile: async () => ok(JSON.stringify({ metrics: { lead_time: "120" } })),
    listFactoryLessons: async () => [],
    runLessonRecords: async () => [],
    saveRunLessons: async () => ok({ runs: 1, records: 2, refused: 0 }),
    loadRunLessons: async () => ok({ runs: 2, records: 3, refused: 1 }),
    now: () => new Date("2026-03-01T12:00:00Z"),
  };
}

describe("memory CLI command", () => {
  test("lessons saves and loads a folder, and refuses anything else", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { memory: fakeMemoryPort() });
    expect(await memoryCommand.run(["lessons", "save", "out"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toBe("✓ Saved 2 records of 1 run");
    expect(await memoryCommand.run(["lessons", "load", "out"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toBe("✓ Loaded 3 records of 2 runs");
    expect(io.errLines.at(-1)).toBe("⚠ Left out 1 line that no run writes");
    for (const bad of [[], ["save"], ["merge", "out"], ["load", "--all"], ["load", "a", "b"]]) {
      expect(await memoryCommand.run(["lessons", ...bad], ctx)).toBe(1);
      expect(io.errLines.at(-1)).toContain("memory lessons <save|load> <folder>");
    }
  });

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

  const remembering = async (picks?: readonly number[]) => {
    const asked: string[] = [];
    const decide: MemoryCliPort["agent"]["decide"] = async (req) => {
      asked.push(req.data);
      const value = req.schema.parse({ entries: picks });
      return ok({ value, usage: USAGE });
    };
    const memory = { ...fakeMemoryPort(), ...(picks ? { agent: { decide } } : {}) };
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { memory });
    const run = async (...args: string[]) => {
      expect(await memoryCommand.run(args, ctx)).toBe(0);
      return io.outLines.at(-1) ?? "";
    };
    await run("decision", "auth", "A session ends after 15 minutes");
    await run("pattern", "errors", "Return", "a", "Result", "and", "never", "throw");
    return { run, io, asked };
  };

  test("search finds an entry by its words, in any order", async () => {
    const { run } = await remembering();
    expect(await run("search", "minutes", "session")).toBe(
      "  [decisions] auth: A session ends after 15 minutes",
    );
    expect(await run("search", "throwing")).toContain("errors pattern: Return a Result");
    expect(await run("search", "kubernetes")).toBe('No memories matching "kubernetes"');
  });

  test("search --semantic gives the entries that Claude picked", async () => {
    const { run, asked } = await remembering([1, 1, 99]);
    const found = await run("search", "--semantic", "why am I logged out?");
    expect(asked[0]).toContain("why am I logged out?");
    const first = asked[0]?.split("\n").find((l) => l.startsWith("1. ")) ?? "";
    expect(found).toBe(`  ${first.slice(3)}`);
  });

  test("search --semantic goes by words and says so when Claude gives no answer", async () => {
    const { run, io } = await remembering();
    expect(await run("search", "--semantic", "session")).toContain("ends after 15 minutes");
    expect(io.errLines.join("")).toContain("not signed in");
  });

  const analyzing = async (value?: unknown) => {
    const decide: MemoryCliPort["agent"]["decide"] = async (req) =>
      ok({ value: req.schema.parse(value), usage: USAGE });
    const fake = fakeMemoryPort();
    const log = "(fail) logs in [2ms]\nerror: expected 200, received 401\nexit code 1";
    const memory: MemoryCliPort = {
      ...{ ...fake, ...(value ? { agent: { decide } } : {}) },
      readTextFile: async (path) =>
        path === "test.log" ? ok(log) : err({ kind: "not_found", message: "no such file" }),
    };
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { memory });
    const run = (...args: string[]) => memoryCommand.run(["analyze-failure", ...args], ctx);
    return { io, run, search: () => memoryCommand.run(["search", "401"], ctx) };
  };

  test("analyze-failure asks Claude and remembers the fix", async () => {
    const answer = { class: "execution", root_cause: "The token is stale", fix: "Renew it" };
    const { io, run, search } = await analyzing(answer);
    expect(await run("test.log", "test")).toBe(0);
    expect(JSON.parse(io.outLines.at(-1) ?? "")).toEqual({
      ...{ stage: "test", source: "claude" },
      ...answer,
    });
    await search();
    expect(io.outLines.at(-1)).toContain("received 401");
    expect(io.outLines.at(-1)).toContain("(fix: Renew it)");
  });

  test("analyze-failure goes by rules without Claude, and fails without its log", async () => {
    const { io, run } = await analyzing();
    expect(await run("test.log", "test")).toBe(0);
    const said = JSON.parse(io.outLines.at(-1) ?? "");
    expect(said).toMatchObject({ source: "rules", reason: "No answer: not signed in" });
    expect(await run("missing.log")).toBe(1);
    expect(io.errLines.at(-1)).toContain("File not found: missing.log");
  });

  test("a metric that grows by more than a fifth is pointed out", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { memory: fakeMemoryPort() });
    for (const seconds of ["100", "115", "150"]) {
      await memoryCommand.run(["metric", "build_s", seconds], ctx);
    }
    expect(io.errLines).toEqual(["⚠ build_s grew by 30%: it was 115"]);
  });
});

describe("memory import", () => {
  async function importText(text: string) {
    const io = captureIO();
    const memory = { ...fakeMemoryPort(), readTextFile: async () => ok(text) };
    const ctx = commandContext(io, undefined, {}, undefined, { memory });
    const code = await memoryCommand.run(["import", "x.json"], ctx);
    return { code, out: io.outLines, err: io.errLines };
  }

  test("refuses a file that is no memory export", async () => {
    for (const text of ['{"a":1}', "[]", '{"repo":"a/b","lessons":[]}', "null"]) {
      const refused = { code: 1, out: [], err: ["✗ Not a memory export: x.json"] };
      expect(await importText(text)).toEqual(refused);
    }
  });

  test("imports a file that has only some of the parts", async () => {
    const got = await importText('{"metrics":{"lead_time":"120"}}');
    expect(got).toEqual({ code: 0, out: ["✓ Imported memory from x.json"], err: [] });
  });
});

describe("memory capture refusals", () => {
  test("names every path that could not be read, and saves nothing", async () => {
    const io = captureIO();
    let saves = 0;
    const save = async () => {
      saves++;
      return ok(undefined);
    };
    const memory: MemoryCliPort = {
      ...fakeMemoryPort(),
      saveRepoMemory: save,
      saveGlobalMemory: save,
      readCaptureInputs: async () => err({ kind: "not_found", message: "no /a\nno /b" }),
    };
    const ctx = commandContext(io, undefined, {}, undefined, { memory });

    expect(await memoryCommand.run(["capture", "/a", "/b"], ctx)).toBe(1);
    expect(io.errLines.join("\n")).toContain("✗ no /a\n✗ no /b");
    expect(io.outLines).toEqual([]);
    expect(saves).toBe(0);
  });
});

describe("memory fix-outcome refusals", () => {
  test("names only what is missing, and refuses an empty value without recording it", async () => {
    // [args, named outside the usage line, not named there]
    const cases: readonly (readonly [string[], string?, string?])[] = [
      [["p", "true"], "resolved", "applied"],
      [["p"], "applied"],
      [["p", "true", ""]],
      [["p", "", "true"]],
    ];
    for (const [args, named, unnamed] of cases) {
      const memory = fakeMemoryPort();
      const counts = { times_fix_applied: 2, times_fix_resolved: 1, fix_effectiveness_rate: 50 };
      const seen = { seen_count: 1, last_seen: "", weight: 1, timestamp: 0 };
      const failure = { pattern: "p", stage: "build", category: "general", ...seen, ...counts };
      const empty = emptyRepoMemory("abc123456789", "test-org/test-repo");
      await memory.saveRepoMemory({ ...empty, failures: [failure] });
      const before = structuredClone(await memory.loadRepoMemory(await memory.repoIdentity()));
      const io = captureIO();
      const ctx = commandContext(io, undefined, {}, undefined, { memory });

      const code = await memoryCommand.run(["fix-outcome", ...args], ctx);
      expect({ args, refused: code !== 0 }).toEqual({ args, refused: true });
      expect(await memory.loadRepoMemory(await memory.repoIdentity())).toEqual(before);
      const said = io.errLines.join("\n").replace(/Usage:.*/g, "");
      if (named) expect(said).toContain(named);
      if (unnamed) expect(said).not.toContain(unnamed);
    }
  });
});
