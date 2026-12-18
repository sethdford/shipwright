import { describe, expect, test } from "bun:test";
import { buildHygieneReport, buildPlatformHygieneReport, countHardcodedFallbacks } from "./hygiene";

describe("hygiene domain", () => {
  test("builds structured hygiene and platform-refactor reports", () => {
    const fallbacks = countHardcodedFallbacks(["curl http://localhost:8767/health || echo 0"]);
    expect(fallbacks).toBe(2);
    const counts = {
      scripts: 10,
      tests: 8,
      namingIssues: 0,
      deadCandidates: 1,
      dependencies: 5,
      hardcodedFallbacks: fallbacks,
    };
    const report = buildHygieneReport("/repo", counts, "2026-12-18T00:00:00Z");
    expect(report.sections.structure.scripts).toBe(10);
    const plat = buildPlatformHygieneReport(counts, "2026-12-18T00:00:00Z");
    expect(plat.counts.hardcoded_fallbacks).toBe(2);
  });
});
