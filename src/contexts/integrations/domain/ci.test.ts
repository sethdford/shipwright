import { describe, expect, test } from "bun:test";
import {
  analyzeWorkflowYaml,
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

  test("injects cache steps, analyzes, and validates a workflow", () => {
    const step =
      "    steps:\n      - uses: actions/checkout@v4\n      - name: Work\n        run: make\n";
    const yaml = `name: Work\non: push\njobs:\n  build:\n${step}  test:\n${step}`;
    const withCache = injectCacheSteps(yaml, "      - uses: actions/cache@v4");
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
