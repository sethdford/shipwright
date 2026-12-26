import { describe, expect, test } from "bun:test";
import { buildSemanticWorldGraph, parseSourceModule } from "./ast-graph";

const importsOf = (content: string) => parseSourceModule({ path: "src/a.ts", content }).imports;

describe("the modules a file imports", () => {
  test.each([
    ['import { a } from "./a";', ["./a"]],
    ['import type { A } from "./a";', ["./a"]],
    ['import "./side-effect";', ["./side-effect"]],
    ['export * from "./b";', ["./b"]],
    ['const m = await import("./lazy");', ["./lazy"]],
    ['export const lazy = () => import("./lazy");', ["./lazy"]],
    ['export function f() {}\nimport { a } from "./a"', ["./a"]],
  ])("%s", (content, specs) => {
    expect(importsOf(content)).toEqual(specs);
  });

  test("a string that an export holds is no import", () => {
    expect(importsOf('export const name = "./not-a-module";')).toEqual([]);
  });
});

test("modules that name the same table or SLO share one node", () => {
  const content = 'db.run("UPDATE Runs SET x = 1"); // @slo merge-time';
  const files = ["src/a.ts", "src/b.ts"].map((path) => ({ path, content }));
  const { nodes, edges } = buildSemanticWorldGraph(files);
  expect(nodes.map((n) => n.id)).toEqual(["src/a.ts", "table:runs", "slo:merge-time", "src/b.ts"]);
  expect(edges).toHaveLength(4);
});
