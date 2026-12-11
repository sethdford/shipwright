import { describe, expect, test } from "bun:test";
import {
  analyzeWorkflowYaml,
  extractReferencedSecrets,
  generateWorkflowYaml,
  insertCacheSteps,
  parseCiArgs,
  parseEnabledPipelineStages,
  parseGitRemoteOwnerRepo,
  renderBadgeMarkdown,
  renderCiHelp,
  renderRunnersList,
  renderRunnersRecommend,
  renderWorkflowAnalysis,
  validateWorkflowYaml,
} from "./ci";

describe("ci domain", () => {
  test("parses subcommands and flags", () => {
    expect(parseCiArgs([]).subcommand).toBe("help");
    expect(parseCiArgs(["--help"]).subcommand).toBe("help");
    expect(parseCiArgs(["version"]).subcommand).toBe("version");
    expect(parseCiArgs(["generate", "cfg.json", "my-ci"])).toEqual({
      subcommand: "generate",
      rawSubcommand: "generate",
      rest: ["cfg.json", "my-ci"],
    });
    expect(parseCiArgs(["nonexistent"]).subcommand).toBe("unknown");
  });

  test("generates workflow YAML from enabled stages", () => {
    const stages = parseEnabledPipelineStages(
      JSON.stringify({
        stages: [
          { id: "build", enabled: true },
          { id: "test", enabled: true },
          { id: "deploy", enabled: false },
        ],
      }),
    );
    expect(stages).toEqual(["build", "test"]);
    const yaml = generateWorkflowYaml("shipwright-generated", stages);
    expect(yaml).toContain("name: Shipwright-generated");
    expect(yaml).toContain("  build:");
    expect(yaml).toContain("  test:");
    expect(yaml).not.toContain("  deploy:");
  });

  test("analyzes, validates, caches, extracts secrets, and renders badges", () => {
    const wf = `name: Test\non:\n  push:\n    branches: [main]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - name: Run tests\n        run: npm test\n`;
    expect(validateWorkflowYaml(wf).valid).toBe(true);
    expect(validateWorkflowYaml("jobs:\n  a: 1\n").valid).toBe(false);

    const analysis = analyzeWorkflowYaml("test.yml", wf);
    expect(analysis.jobCount).toBeGreaterThanOrEqual(1);
    expect(analysis.stepCount).toBe(1);
    expect(analysis.cacheSteps).toBe(0);
    expect(renderWorkflowAnalysis(analysis)).toContain("Cache steps: 0");

    const cached = insertCacheSteps(wf, "      - uses: actions/cache@v4");
    expect(cached).toContain("actions/cache@v4");

    const secrets = extractReferencedSecrets([
      "token: ${{ secrets.MY_TOKEN }}",
      "x: ${{ secrets.API_KEY }}",
    ]);
    expect(secrets).toEqual(["API_KEY", "MY_TOKEN"]);

    expect(parseGitRemoteOwnerRepo("git@github.com:testorg/testrepo.git")).toEqual({
      owner: "testorg",
      repo: "testrepo",
    });
    expect(renderBadgeMarkdown("test", "testorg", "testrepo")).toContain(
      "https://github.com/testorg/testrepo/actions/workflows/test.yml/badge.svg",
    );
    expect(renderRunnersList()).toContain("ubuntu-latest");
    expect(renderRunnersRecommend()).toContain("recommendations");
    expect(renderCiHelp()).toContain("COMMANDS");
  });
});
