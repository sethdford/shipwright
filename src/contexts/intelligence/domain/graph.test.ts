import { describe, expect, test } from "bun:test";
import { modelOf } from "../../../testing/repo-model-fixture";
import { buildGraph, type RepoGraph } from "./graph";
import { entityIndex, localize } from "./localize";
import { renderBrief } from "./render";

const REPO = {
  "src/budget.ts": [
    "/** Blocks dispatch when the daily cap is spent. */",
    "export function evaluateBudget(spent: number, cap: number): boolean {",
    "  return spent < cap;",
    "}",
  ].join("\n"),
  "src/daemon.ts": [
    'import { evaluateBudget } from "./budget";',
    "export function dispatchIssue(n: number) {",
    "  if (!evaluateBudget(n, 3)) return;",
    "}",
  ].join("\n"),
  "src/tmux.ts": "export function openPane(name: string) {\n  return name;\n}\n",
  "src/budget.test.ts":
    'import { evaluateBudget } from "./budget";\ntest("x", () => evaluateBudget(1, 2));\n',
  "src/daemon.test.ts": 'import { dispatchIssue } from "./daemon";\n',
};

const graph: RepoGraph = buildGraph(modelOf(REPO));

describe("localize", () => {
  test("prose finds the file and the definition, with the reason", () => {
    const located = localize(graph, entityIndex(graph), "Dispatch ignores the daily budget cap");
    expect(located[0]?.path).toBe("src/budget.ts");
    expect(located[0]?.symbols.map((s) => s.name)).toContain("evaluateBudget");
    expect(located[0]?.why.join(" ")).toContain("budget");
    expect(located.map((l) => l.path)).not.toContain("src/tmux.ts");
  });

  test("a name mentioned outright is the strongest signal", () => {
    const located = localize(graph, entityIndex(graph), "openPane crashes");
    expect(located[0]?.path).toBe("src/tmux.ts");
    expect(located[0]?.why).toContain("named in the task");
  });

  test("nothing matches: nothing is returned", () => {
    expect(localize(graph, entityIndex(graph), "zzz qqq")).toEqual([]);
  });
});

describe("render", () => {
  test("the brief names files, tests and owners, and the tools only when attached", () => {
    const located = localize(graph, entityIndex(graph), "daily budget cap");
    const input = {
      located,
      tests: new Map([
        ["src/budget.ts", [{ path: "src/budget.test.ts", via: "imports" as const }]],
      ]),
      owners: new Map([["src/budget.ts", ["@core"]]]),
      stats: { files: 5, symbols: 4 },
    };
    const brief = renderBrief(input);
    expect(brief).toContain("## Repository model");
    expect(brief).toContain("tests: src/budget.test.ts");
    expect(brief).toContain("owners: @core");
    expect(brief).not.toContain("repomodel");
    expect(renderBrief({ ...input, located: [] })).toBe("");
  });
});
