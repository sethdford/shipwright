import { describe, expect, test } from "bun:test";
import {
  buildExplorerPrompt,
  EXPLORER_TOOLS,
  renderExplorerPacket,
  shouldInvokeCheapExplorer,
} from "./explorer-packet";

describe("Cheap AST Explorer domain (arXiv:2608.29675)", () => {
  test("skips LLM explorer when deterministic AST already found >= 2 candidate files", () => {
    expect(shouldInvokeCheapExplorer(["src/a.ts", "src/b.ts"])).toBe(false);
    expect(shouldInvokeCheapExplorer(["src/a.ts"])).toBe(true);
    expect(shouldInvokeCheapExplorer([])).toBe(true);
    expect(EXPLORER_TOOLS).toEqual(["Read", "Glob", "Grep"]);
  });

  test("renders bounded high-signal localization packet", () => {
    const prompt = buildExplorerPrompt(["src/foo.ts"]);
    expect(prompt).toContain("src/foo.ts");
    const rendered = renderExplorerPacket({
      candidateFiles: ["src/foo.ts", "src/bar.ts"],
      relatedTests: ["src/foo.test.ts"],
      briefText: "AST graph brief",
      explorerNotes: "Check FooService.run",
      explorerCostUsd: 0.04,
      source: "ast+llm",
    });
    expect(rendered).toContain("Candidate files: src/foo.ts, src/bar.ts");
    expect(rendered).toContain("Related tests: src/foo.test.ts");
    expect(rendered).toContain("Check FooService.run");
  });
});
