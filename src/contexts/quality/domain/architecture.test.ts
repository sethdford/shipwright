import { describe, expect, test } from "bun:test";
import {
  evolveArchitectureModel,
  inferArchitectureModel,
  parseArchitectureArgs,
  renderArchitectureHelp,
  validateDiffAgainstModel,
} from "./architecture";

describe("architecture domain", () => {
  test("parses subcommands and help", () => {
    expect(parseArchitectureArgs([])).toEqual({ kind: "help" });
    expect(parseArchitectureArgs(["build", "/repo"])).toEqual({
      kind: "build",
      repoRoot: "/repo",
    });
    expect(parseArchitectureArgs(["validate", "diff", "m.json"])).toEqual({
      kind: "validate",
      diff: "diff",
      modelFile: "m.json",
    });
    expect(parseArchitectureArgs(["evolve", "m.json", "add layer: billing"])).toEqual({
      kind: "evolve",
      modelFile: "m.json",
      summary: "add layer: billing",
    });
    expect(parseArchitectureArgs(["nope"])).toEqual({ kind: "unknown", subcommand: "nope" });
    expect(renderArchitectureHelp("4.1.0")).toContain("architecture_enabled");
  });

  test("infers layers, patterns, conventions, and dependencies deterministically", () => {
    const model = inferArchitectureModel(
      {
        files: ["src/contexts/quality/domain/a.ts", "scripts/sw-pipeline.sh"],
        manifestName: "package.json",
        manifestText: '{"dependencies":{"zod":"^3.0.0"}}',
        readmeText: "# Repo",
      },
      "abc123def456",
      "2026-12-18T12:00:00Z",
    );
    expect(model.layers).toEqual(["scripts", "src"]);
    expect(model.patterns).toContain("ports-and-adapters");
    expect(model.patterns).toContain("pipeline");
    expect(model.conventions).toContain("typescript-strict");
    expect(model.conventions).toContain("bash3.2");
    expect(model.dependencies).toEqual(["zod"]);
  });

  test("detects domain I/O and bash 3.2 violations", () => {
    const model = {
      layers: ["src", "scripts"],
      patterns: ["ports-and-adapters"],
      conventions: ["bash3.2"],
      dependencies: [],
      built_at: "2026-12-18T12:00:00Z",
      repo_hash: "123",
    };
    const badDiff = [
      "diff --git a/src/contexts/quality/domain/x.ts b/src/contexts/quality/domain/x.ts",
      '+import { readFileSync } from "node:fs";',
      "+declare -A bad_map",
    ].join("\n");
    const violations = validateDiffAgainstModel(badDiff, model);
    expect(violations).toHaveLength(2);
    expect(validateDiffAgainstModel("+const x = 1;", model)).toEqual([]);
  });

  test("evolves model when new layer or pattern is described", () => {
    const model = {
      layers: ["core"],
      patterns: ["modular"],
      conventions: ["standard"],
      dependencies: [],
      built_at: "2026-12-18T12:00:00Z",
      repo_hash: "123",
    };
    expect(evolveArchitectureModel(model, "minor refactor", "2026-12-18T13:00:00Z").evolved).toBe(
      false,
    );
    const evolved = evolveArchitectureModel(
      model,
      "Added layer: telemetry and pattern: cqrs",
      "2026-12-18T13:00:00Z",
    );
    expect(evolved.evolved).toBe(true);
    expect(evolved.updated?.layers).toContain("telemetry");
    expect(evolved.updated?.patterns).toContain("cqrs");
  });
});
