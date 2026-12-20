import { describe, expect, test } from "bun:test";
import {
  emitFuzzRegressionTest,
  generateFuzzCorpus,
  runCrashFuzz,
  runDifferentialFuzz,
  shrinkFailingInput,
} from "./swe-fuzz";

describe("SWE-Fuzz Autonomous Differential Fuzzer & Crash Shrinker (arXiv:2612.11350)", () => {
  test("discovers hidden edge-case crashes and shrinks reproducers via delta-debugging", () => {
    const buggyParser = (raw: string): string => {
      if (raw.includes("..")) throw new Error("Unhandled path traversal panic");
      return raw.trim();
    };
    const report = runCrashFuzz("parseRoute", buggyParser, { iterations: 60, seed: 7 });
    expect(report.verdict).toBe("CRASH_FOUND");
    expect(report.uniqueCrashes).toBe(1);
    const finding = report.findings[0];
    expect(finding).toBeDefined();
    expect(finding?.minimizedInput).toBe("..");
    expect((finding?.minimizedLength ?? 99) < (finding?.originalLength ?? 0)).toBe(true);

    const reg = finding ? emitFuzzRegressionTest("parseRoute", finding) : "";
    expect(reg).toContain("REQ-FUZZ");
    expect(reg).toContain('".."');
  });

  test("catches behavioral divergence in differential fuzzing and passes equivalent functions", () => {
    const baseline = (s: string) => s.length;
    const fastEquiv = (s: string) => [...s].reduce((n, ch) => n + ch.length, 0);
    const buggyOpt = (s: string) => (s.includes("\0") ? -1 : s.length);

    expect(runDifferentialFuzz("len", baseline, fastEquiv, { iterations: 80 }).verdict).toBe(
      "PASS",
    );
    const bad = runDifferentialFuzz("len", baseline, buggyOpt, { iterations: 80 });
    expect(bad.verdict).toBe("CRASH_FOUND");
    expect(bad.findings[0]?.minimizedInput).toBe("\0");
  });

  test("generates deterministic replayable corpus and shrinks long failing strings", () => {
    const a = generateFuzzCorpus("string", 40, 123);
    const b = generateFuzzCorpus("string", 40, 123);
    expect(a).toEqual(b);
    const shrunk = shrinkFailingInput("prefix---BOOM---suffix", (s) => s.includes("BOOM"));
    expect(shrunk).toBe("BOOM");
  });
});
