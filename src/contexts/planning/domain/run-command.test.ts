import { describe, expect, test } from "bun:test";
import {
  chooseTemplate,
  deriveTemplate,
  renderRun,
  templateHelperPaths,
  templateProblem,
  testsManyPackages,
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
    ["go test ./...", ["go", "test", "-count=1", "-run={tests}", "{dir}"]],
    ["cargo test", ["cargo", "test", "--test", "{stem}"]],
    ["cargo test --no-fail-fast", ["cargo", "test", "--test", "{stem}"]],
    [
      "./mvnw -B test",
      [
        ...["./mvnw", "-B", "-pl", "{module}", "-am"],
        ...["-Dtest={stem}", "-Dsurefire.failIfNoSpecifiedTests=false", "test"],
      ],
    ],
    [
      "mvn -pl core test",
      ["mvn", "-pl", "core", "-Dtest={stem}", "-Dsurefire.failIfNoSpecifiedTests=false", "test"],
    ],
    ["make test", null],
    ["bun run test", null],
    ["npm test && rm -rf /", null],
    ["pytest $FLAGS", null],
  ])("%s", (cmd, want) => {
    expect(deriveTemplate(cmd)).toEqual(want);
  });
});

describe("renderRun", () => {
  test("names the Maven module that holds the test", () => {
    const at = (path: string) => renderRun(["{module}"], path)[0];
    expect(at("engine/src/test/java/a/XTest.java")).toBe("engine");
    expect(at("libs/core/src/test/java/a/XTest.java")).toBe("libs/core");
    expect(at("src/test/java/a/src/XTest.java")).toBe(".");
  });

  test("runs only the tests of a Go file, not the others of its package", () => {
    const go = ["go", "test", "-run={tests}", "{dir}"];
    const file =
      "package a\n\nfunc TestAC1(t *testing.T) {\n}\n\nfunc help() {}\nfunc TestAC2_more(t *testing.T) {}\n";
    expect(renderRun(go, "a/x_test.go", file)[2]).toBe("-run=^(TestAC1|TestAC2_more)$");
    expect(renderRun(go, "a/x_test.go", "package a\n")[2]).toBe("-run=.");
  });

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

describe("testsManyPackages", () => {
  const says = (cmd: string, script: string) =>
    testsManyPackages(cmd, JSON.stringify({ scripts: { test: script } }));

  test("sees a script that hands on to the packages of a monorepo", () => {
    expect(says("pnpm test", "turbo test --continue --filter=./packages/*")).toBe(true);
    expect(says("npm test", "npm run test -w server && npm run test -w client")).toBe(true);
    expect(says("npm test", "nx run-many -t test")).toBe(true);
    expect(says("yarn test", "yarn workspaces foreach run test")).toBe(true);
    expect(says("pnpm run test", "pnpm -r test")).toBe(true);
  });

  test("leaves every other script and command alone", () => {
    expect(says("npm test", "tsc && vitest run")).toBe(false);
    expect(says("npm test", "pnpm lint && vitest run")).toBe(false);
    expect(says("bun test", "turbo test")).toBe(false);
    expect(testsManyPackages("npm test", "{")).toBe(false);
  });
});
