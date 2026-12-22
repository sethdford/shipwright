import { describe, expect, test } from "bun:test";
import { buildHygieneReport, buildPlatformHygieneReport, inspect } from "./hygiene";
import { neverMentioned, oddNames, surveySources, unusedPackages } from "./source-survey";

const file = (path: string, text = "") => ({ path, text });

describe("source survey", () => {
  test("counts files, lines and functions of several languages", () => {
    const found = surveySources([
      file("src/a.ts", "export function one() {}\nconst two = (a: number) => a;\nconst x = 3;\n"),
      file("run.sh", "go() {\n  :\n}\n"),
      file("lib/b.py", "def three():\n    pass"),
      file("main.go", "func (s *S) four() {}\n"),
      file("src/a.test.ts", "function helper() {}\n"),
      file("tests/test_b.py"),
      file("README.md", "function no() {}"),
    ]);
    expect(found.sources).toHaveLength(4);
    expect(found.tests).toHaveLength(2);
    expect(found).toMatchObject({ lines: 9, functions: 5 });
  });

  test("finds functions that nothing else mentions, also not a document", () => {
    const files = [
      file("a.ts", "export function used() {}\nexport function lost() {}\nfunction main() {}\n"),
      file("b.ts", "used();"),
      file("c.sh", "documented() {\n:\n}\n"),
      file("README.md", "Call documented."),
    ];
    expect(neverMentioned(files)).toEqual(["a.ts: lost"]);
  });

  test("finds packages that nothing mentions", () => {
    const manifest = {
      dependencies: { zod: "4", lost: "1" },
      devDependencies: { "@types/node": "24", biome: "2" },
      scripts: { lint: "biome check" },
    };
    const files = [
      file("package.json", JSON.stringify(manifest)),
      file("bun.lock", "lost"),
      file("a.ts", 'import { z } from "zod";'),
    ];
    expect(unusedPackages(files)).toEqual({ declared: 4, unused: ["lost"] });
    expect(unusedPackages([])).toEqual({ declared: 0, unused: [] });
  });

  test("names stand out only against a clear style", () => {
    const kebab = ["a-b.ts", "c-d.ts", "e-f.ts", "g-h.ts"].map((p) => file(p));
    expect(oddNames([...kebab, file("snake_case.ts"), file("plain.ts")])).toEqual([
      "snake_case.ts",
    ]);
    expect(oddNames([file("a-b.ts"), file("c_d.ts")])).toEqual([]);
    expect(oddNames([file("my notes.md")])).toEqual(["my notes.md"]);
  });
});

describe("hygiene reports", () => {
  test("say what is missing and what was found", () => {
    const found = inspect([
      file("start.sh", "go() {\n curl http://localhost:8767/health || echo 0\n}\n"),
    ]);
    expect(buildHygieneReport("/repo", found, "now").sections).toEqual({
      structure: { sources: 1, tests: 0, missing: ["README", ".gitignore", "tests"], ok: false },
      naming: { issues: [], ok: true },
      dead_code: { candidates: ["start.sh: go"] },
      dependencies: { count: 0, unused: [] },
    });
    expect(buildPlatformHygieneReport(found, "now").counts).toEqual({
      hardcoded_fallbacks: 2,
      scripts_scanned: 1,
    });
  });
});
