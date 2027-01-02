import { describe, expect, test } from "bun:test";
import {
  decayMemoryEntries,
  emptyRepoMemory,
  isMemoryExport,
  promoteGlobalPatterns,
  recordFixOutcome,
  upsertFailureEntry,
} from "./memory";
import { detectProjectPatterns, extractArtifactsLearnings } from "./memory-analysis";
import { parseMemoryArgs } from "./memory-render";

describe("memory domain", () => {
  test("knows a memory export by its parts, even empty ones", () => {
    for (const part of ["patterns", "failures", "decisions", "metrics"]) {
      expect(isMemoryExport({ [part]: null })).toBe(true);
    }
    for (const value of [{}, { a: 1 }, [], null, "patterns", 5]) {
      expect(isMemoryExport(value)).toBe(false);
    }
  });

  test("detects node/express/jest/esm and rust/go/python project patterns", () => {
    const node = detectProjectPatterns(
      JSON.stringify({
        type: "module",
        scripts: { test: "jest" },
        dependencies: { express: "^4.18.0" },
        devDependencies: { jest: "^29.0.0" },
      }),
      ["package.json"],
    );
    expect(node.project.type).toBe("node");
    expect(node.project.framework).toBe("express");
    expect(node.project.test_runner).toBe("jest");
    expect(node.conventions.import_style).toBe("esm");

    expect(detectProjectPatterns(null, ["Cargo.toml"]).project.type).toBe("rust");
    expect(detectProjectPatterns(null, ["go.mod"]).project.type).toBe("go");
    expect(detectProjectPatterns(null, ["pyproject.toml"]).project.type).toBe("python");
  });

  test("deduplicates failures, tracks fix outcomes, promotes globals, and decays old entries", () => {
    let failures = upsertFailureEntry(
      [],
      { pattern: "ENOENT db.js", stage: "build" },
      "2026-01-01T00:00:00Z",
      100,
    );
    failures = upsertFailureEntry(
      failures,
      { pattern: "ENOENT db.js", stage: "build" },
      "2026-01-02T00:00:00Z",
      200,
    );
    failures = upsertFailureEntry(
      failures,
      { pattern: "ENOENT db.js", stage: "build" },
      "2026-01-03T00:00:00Z",
      300,
    );
    expect(failures[0]?.seen_count).toBe(3);

    failures = recordFixOutcome(failures, "ENOENT db.js", true, true, "2026-01-04T00:00:00Z", 400);
    expect(failures[0]?.times_fix_applied).toBe(1);
    expect(failures[0]?.times_fix_resolved).toBe(1);
    expect(failures[0]?.fix_effectiveness_rate).toBe(100);

    const global = promoteGlobalPatterns(failures, { common_patterns: [] }, 3);
    expect(global.common_patterns.length).toBe(1);

    const snap = { ...emptyRepoMemory("abc123", "acme/app"), failures };
    const decayed = decayMemoryEntries(snap, 30, 30 * 86_400 + 1000);
    expect(decayed.failures[0]?.weight).toBe(0.5);
  });

  test("extracts artifact learnings and parses memory CLI args", () => {
    const learned = extractArtifactsLearnings({
      stateText: "",
      testLogText: "PASS tests/a.test.js\nTests: 3 passed, 3 total",
      reviewText: "- **[Bug]** Missing null check",
      errorLogLines: ['{"type":"test","error":"TypeError: undefined"}'],
    });
    expect(learned.failures.length).toBe(1);
    expect(learned.reviewFindings.length).toBe(1);
    expect(parseMemoryArgs(["search", "--semantic", "auth"]).ok).toBe(true);
    expect(parseMemoryArgs(["bogus"]).ok).toBe(false);
  });

  test("memory metric takes only a number, and keeps the text that was typed", () => {
    for (const value of ["12", "1.5", "0", "-3", "+4", ".5", "1e3", "007"]) {
      expect(parseMemoryArgs(["metric", "speed", value])).toEqual({
        ok: true,
        value: { kind: "metric", name: "speed", value },
      });
    }
    const refused = ["abc", "12abc", "", " ", " 12", "0x10", "NaN", "Infinity", "1e999", "1.2.3"];
    for (const value of refused) {
      expect(parseMemoryArgs(["metric", "speed", value])).toEqual({
        ok: false,
        error: `Invalid value: '${value}' (must be a number)`,
      });
    }
  });
});
