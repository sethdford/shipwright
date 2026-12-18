import { describe, expect, test } from "bun:test";
import {
  computeQualityScore,
  evaluateAssertions,
  generateFileMutations,
  isValidJson,
  parseEvidenceArgs,
  parseEvidencePolicy,
} from "./evidence";
import { renderEvidenceStatus } from "./evidence-render";

describe("evidence domain", () => {
  test("parseEvidenceArgs handles all subcommands", () => {
    expect(parseEvidenceArgs([])).toEqual({ kind: "help" });
    expect(parseEvidenceArgs(["capture", "cli"])).toEqual({ kind: "capture", typeFilter: "cli" });
    expect(parseEvidenceArgs(["verify"])).toEqual({ kind: "verify" });
    expect(parseEvidenceArgs(["pre-pr"])).toEqual({ kind: "pre-pr", typeFilter: "" });
    expect(parseEvidenceArgs(["status"])).toEqual({ kind: "status" });
    expect(parseEvidenceArgs(["types"])).toEqual({ kind: "types" });
    expect(parseEvidenceArgs(["quality-score"])).toEqual({ kind: "quality-score" });
    expect(parseEvidenceArgs(["artifact", "log", "a.txt"])).toEqual({
      kind: "artifact",
      name: "log",
      path: "a.txt",
    });
    expect(parseEvidenceArgs(["bogus"])).toEqual({ kind: "unknown", subcommand: "bogus" });
  });

  test("parseEvidencePolicy reads collectors and freshness settings", () => {
    const policy = parseEvidencePolicy(
      JSON.stringify({
        evidence: {
          artifactMaxAgeMinutes: 60,
          requireFreshArtifacts: false,
          collectors: [{ name: "cli-true", type: "cli", command: "true" }],
        },
      }),
    );
    expect(policy.artifactMaxAgeMinutes).toBe(60);
    expect(policy.requireFreshArtifacts).toBe(false);
    expect(policy.collectors).toHaveLength(1);
    expect(parseEvidencePolicy(null).artifactMaxAgeMinutes).toBe(30);
  });

  test("evaluateAssertions checks built-in and generic content assertions", () => {
    const body = '{"status":"ok","version":"1.0"}';
    expect(evaluateAssertions(["status-ok", "response-has-version", "valid-json"], body)).toEqual(
      [],
    );
    expect(evaluateAssertions(["page-title-visible"], body)).toEqual(["page-title-visible"]);
    expect(isValidJson(body)).toBe(true);
    expect(isValidJson("nope")).toBe(false);
  });

  test("generateFileMutations produces operator and trap mutants", () => {
    const src = 'if [[ "$a" -gt 0 ]]; then\n  exit 0\nfi\n';
    const mutants = generateFileMutations(src);
    expect(mutants.length).toBe(2);
    expect(mutants.some((m) => m.includes("-lt"))).toBe(true);
    expect(mutants.some((m) => m.includes("exit 1"))).toBe(true);
  });

  test("computeQualityScore weights mutation, property, invariant, and collectors", () => {
    const manifest = {
      captured_at: "2026-01-01T00:00:00Z",
      captured_epoch: 100,
      collector_count: 2,
      passed: 2,
      failed: 0,
      collectors: [
        { name: "a", type: "cli", file: "a.json", passed: true },
        { name: "b", type: "cli", file: "b.json", passed: true },
      ],
    };
    const score = computeQualityScore(
      manifest,
      {
        name: "m",
        type: "mutation",
        passed: true,
        captured_at: "",
        captured_epoch: 0,
        details: { mutation_score: 80 },
      },
      {
        name: "p",
        type: "property",
        passed: true,
        captured_at: "",
        captured_epoch: 0,
        details: { failed_count: 0 },
      },
      {
        name: "i",
        type: "invariant",
        passed: true,
        captured_at: "",
        captured_epoch: 0,
        details: {},
      },
    );
    expect(score).toBe(94);
    expect(renderEvidenceStatus(manifest, "/tmp/manifest.json")).toContain(
      "Collectors:  2 (2 passed, 0 failed)",
    );
  });
});
