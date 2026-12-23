import { describe, expect, test } from "bun:test";
import {
  chooseTemplate,
  deriveTemplate,
  renderRun,
  templateHelperPaths,
  templateProblem,
} from "./run-command";

describe("deriveTemplate", () => {
  test.each([
    ["bun test", ["bun", "test", "{file}"]],
    ["bun test ./src ./tools", ["bun", "test", "{file}"]],
    ["bun test src", ["bun", "test", "{file}"]],
    ["pytest -q tests", ["pytest", "-q", "tests", "{file}"]],
    ["pytest tests", ["pytest", "{file}"]],
    ["bun test --timeout 5000 ./src", ["bun", "test", "--timeout", "5000", "{file}"]],
    ["npx vitest run", ["npx", "vitest", "run", "{file}"]],
    ["pytest -q", ["pytest", "-q", "{file}"]],
    ["python -m pytest", ["python", "-m", "pytest", "{file}"]],
    ["npm test", ["npm", "test", "--", "{file}"]],
    ["go test ./...", ["go", "test", "-count=1", "{dir}"]],
    ["cargo test", ["cargo", "test", "--test", "{stem}"]],
    ["make test", null],
    ["bun run test", null],
    ["npm test && rm -rf /", null],
    ["pytest $FLAGS", null],
  ])("%s", (cmd, want) => {
    expect(deriveTemplate(cmd)).toEqual(want);
  });
});

describe("renderRun", () => {
  test("fills file, dir and stem", () => {
    expect(renderRun(["x", "{file}", "{dir}", "{stem}"], "pkg/auth/token_test.go")).toEqual([
      "x",
      "pkg/auth/token_test.go",
      "./pkg/auth",
      "token_test",
    ]);
  });
});

describe("templateProblem and chooseTemplate", () => {
  test("a proposed command must be a known runner naming the file, with no inline code", () => {
    expect(templateProblem(["bun", "test", "{file}"])).toBeNull();
    expect(templateProblem(["curl", "{file}"])).toContain("not a known test runner");
    expect(templateProblem(["bun", "test"])).toContain("never names");
    expect(templateProblem(["node", "-e", "{file}"])).toContain("inline code");
    expect(templateProblem(["node", "--require=evil.js", "{file}"])).toContain("inline code");
  });

  test("templateHelperPaths extracts repo helper scripts referenced by a template", () => {
    expect(templateHelperPaths(["bash", "run.sh", "{file}"])).toEqual(["run.sh"]);
    expect(templateHelperPaths(["./gradlew", "test", "{file}"])).toEqual(["gradlew"]);
    expect(templateHelperPaths(["bun", "test", "--config=./bunfig.toml", "{file}"])).toEqual([
      "bunfig.toml",
    ]);
    expect(templateHelperPaths(["bun", "test", "{file}"])).toEqual([]);
  });

  test("a project's own Python keeps its settings, and its installed files are not locked", () => {
    const cmd = "env PYTHONPATH=src .venv/bin/python -m pytest tests";
    const words = ["env", "PYTHONPATH=src", ".venv/bin/python", "-m", "pytest", "{file}"];
    expect(deriveTemplate(cmd)).toEqual(words);
    expect(templateHelperPaths(words)).toEqual([]);
    expect(deriveTemplate("env A=1")).toBeNull();
    expect(deriveTemplate("env A=1 make test")).toBeNull();
    expect(templateHelperPaths(["node_modules/.bin/jest", "{file}"])).toEqual([]);
  });

  test("configured beats derived beats proposed", () => {
    const proposed = ["npx", "jest", "{file}"];
    expect(
      chooseTemplate({ configured: ["pytest", "{file}"], testCmd: "bun test", proposed }),
    ).toMatchObject({ source: "configured" });
    expect(chooseTemplate({ testCmd: "bun test", proposed })).toMatchObject({ source: "derived" });
    expect(chooseTemplate({ testCmd: "make test", proposed })).toMatchObject({
      source: "proposed",
    });
    expect(chooseTemplate({ testCmd: "make test" }).ok).toBe(false);
  });
});
