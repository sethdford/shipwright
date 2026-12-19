import { describe, expect, test } from "bun:test";
import {
  analyzeWorkflowYaml,
  generatePipelineWorkflowYaml,
  injectCacheSteps,
  parseCiArgs,
  parseRemoteOwnerRepo,
  renderBadgeMarkdown,
  scanWorkflowSecrets,
  validateWorkflowYaml,
} from "./ci";

describe("ci domain", () => {
  test("parses all subcommands and defaults cleanly", () => {
    expect(parseCiArgs([])).toEqual({ kind: "help" });
    expect(parseCiArgs(["--version"])).toEqual({ kind: "version" });
    expect(parseCiArgs(["generate", "cfg.json", "my-ci"])).toEqual({
      kind: "generate",
      configPath: "cfg.json",
      workflowName: "my-ci",
    });
    expect(parseCiArgs(["runners", "recommend"])).toEqual({ kind: "runners", action: "recommend" });
    expect(parseCiArgs(["bogus"])).toEqual({ kind: "unknown", name: "bogus" });
  });

  test("generates workflow YAML from enabled stages, injects cache, analyzes, and validates", () => {
    const cfg = JSON.stringify({
      stages: [
        { id: "build", enabled: true },
        { id: "test", enabled: true },
        { id: "deploy", enabled: false },
      ],
    });
    const gen = generatePipelineWorkflowYaml(cfg, "shipwright-ci");
    expect(gen.stageCount).toBe(2);
    expect(gen.yaml).toContain("name: Shipwright-ci");
    expect(gen.yaml).toContain("  build:");
    expect(gen.yaml).toContain("  test:");
    expect(gen.yaml).not.toContain("  deploy:");

    const withCache = injectCacheSteps(gen.yaml, "      - uses: actions/cache@v4");
    const analysis = analyzeWorkflowYaml("ci.yml", withCache);
    expect(analysis.jobCount).toBe(2);
    expect(analysis.cacheSteps).toBe(1);
    expect(validateWorkflowYaml(withCache).ok).toBe(true);
    expect(validateWorkflowYaml("jobs:\n  a:\n").ok).toBe(false);
  });

  test("scans secrets and parses git remote URLs for badges", () => {
    expect(
      scanWorkflowSecrets([
        `env:\n  A: \${{ secrets.NPM_TOKEN }}\n  B: \${{ secrets.GITHUB_TOKEN }}`,
      ]),
    ).toEqual(["GITHUB_TOKEN", "NPM_TOKEN"]);
    expect(parseRemoteOwnerRepo("git@github.com:testorg/testrepo.git")).toEqual({
      owner: "testorg",
      repo: "testrepo",
    });
    expect(parseRemoteOwnerRepo("https://github.com/sethdford/shipwright.git")).toEqual({
      owner: "sethdford",
      repo: "shipwright",
    });
    expect(renderBadgeMarkdown("test", "testorg", "testrepo")).toContain(
      "https://github.com/testorg/testrepo/actions/workflows/test.yml/badge.svg",
    );
  });
});
