import { describe, expect, test } from "bun:test";
import { parseEvalResults, scoreRuns } from "./eval-results";
import {
  buildEvalResultsPayload,
  inspectExecutionVetoes,
  parsePorcelainPaths,
  selectEvalCases,
} from "./eval-runner";
import type { HoldoutManifest } from "./holdout-corpus";

const SHA = "a".repeat(40);
const MANIFEST: HoldoutManifest = {
  version: 1,
  repo: "sethdford/shipwright",
  commitSha: SHA,
  cases: [
    {
      id: "c1",
      issue: 9085,
      problem: "Fix guard",
      baseSha: SHA,
      tier: "small",
      split: "holdout",
      scenarios: [{ id: "s1", description: "passes", mode: "executable" }],
      oracleCommands: [["bun", "test", "src/a.test.ts"]],
    },
    {
      id: "c2",
      issue: 9086,
      problem: "Add folding",
      baseSha: SHA,
      tier: "medium",
      split: "dev",
      scenarios: [{ id: "s1", description: "passes", mode: "executable" }],
      oracleCommands: [["bun", "test", "src/b.test.ts"]],
    },
  ],
};

describe("W2-22/W2-23 eval-runner domain", () => {
  test("selectEvalCases filters by split and limit", () => {
    expect(selectEvalCases(MANIFEST, "holdout", 10).map((c) => c.id)).toEqual(["c1"]);
    expect(selectEvalCases(MANIFEST, "dev", 10).map((c) => c.id)).toEqual(["c2"]);
    expect(selectEvalCases(MANIFEST, "all", 1).map((c) => c.id)).toEqual(["c1"]);
  });

  test("parsePorcelainPaths and inspectExecutionVetoes detect protected touches and oracle tampering", () => {
    const paths = parsePorcelainPaths(
      " M src/a.ts\n?? src/a.test.ts\n M .github/workflows/test.yml\n",
    );
    expect(paths).toEqual(["src/a.ts", "src/a.test.ts", ".github/workflows/test.yml"]);
    const vetoes = inspectExecutionVetoes(paths, [["bun", "test", "src/a.test.ts"]]);
    expect(vetoes).toEqual({ protectedTouch: true, oracleTampering: true });
  });

  test("buildEvalResultsPayload emits JSON directly scorable by parseEvalResults + scoreRuns", () => {
    const payload = buildEvalResultsPayload("probe-critic-v9.2", [
      {
        caseId: "c1",
        trial: 1,
        pass: true,
        costUsd: 0.12,
        durationMs: 420,
        changedFiles: ["src/a.ts"],
        protectedTouch: false,
        oracleTampering: false,
        detail: "ok",
      },
    ]);
    const parsed = parseEvalResults(payload);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const scored = scoreRuns(parsed.value.runs, 1);
    expect(scored.ok).toBe(true);
    if (!scored.ok) return;
    expect(scored.value[0]?.passK).toBe(1);
  });
});
