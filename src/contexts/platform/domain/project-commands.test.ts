import { describe, expect, test } from "bun:test";
import {
  commandProblem,
  detectProject,
  guideCommands,
  makeTargets,
  type ProjectFiles,
} from "./project-commands";

const files = (over: Partial<ProjectFiles>): ProjectFiles => ({
  names: [],
  packageJson: null,
  makefile: null,
  python: "",
  ...over,
});
const commands = (over: Partial<ProjectFiles>) => {
  const { testCmd, buildCmd, lintCmd } = detectProject(files(over));
  return [testCmd, buildCmd, lintCmd];
};
const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts });

describe("detectProject", () => {
  test("names only the scripts that package.json has", () => {
    expect(commands({ packageJson: pkg({ test: "jest" }) })).toEqual(["npm test", null, null]);
    expect(commands({ packageJson: pkg({ build: "tsc", check: "x" }) })).toEqual([
      null,
      "npm run build",
      "npm run check",
    ]);
    const placeholder = 'echo "Error: no test specified" && exit 1';
    expect(commands({ packageJson: pkg({ test: placeholder }) })[0]).toBeNull();
    expect(commands({ packageJson: "{broken" })).toEqual([null, null, null]);
  });

  test("uses the package manager of the lock file", () => {
    const packageJson = pkg({ test: "x" });
    expect(commands({ packageJson, names: ["bun.lock"] })[0]).toBe("bun run test");
    expect(commands({ packageJson, names: ["pnpm-lock.yaml"] })[0]).toBe("pnpm test");
  });

  test("a Python project without a named tool gets no command", () => {
    expect(detectProject(files({ names: ["app.py"] }))).toMatchObject({
      language: "python",
      testCmd: null,
      buildCmd: null,
      lintCmd: null,
    });
    const python = "[build-system]\n[dependency-groups]\ndev = ['pytest', 'ruff']\nflask";
    expect(commands({ python })).toEqual(["pytest", "pip install -e .", "ruff check ."]);
    expect(commands({ python: "x", names: ["conftest.py", ".flake8"] })).toEqual([
      "pytest",
      null,
      "flake8",
    ]);
  });

  test("a Makefile fills the gaps, with the targets that it has", () => {
    const makefile = "CC := gcc\nall: app\ntest lint: app\n\tgo test\n";
    expect([...makeTargets(makefile)]).toEqual(["all", "test", "lint"]);
    expect(commands({ makefile })).toEqual(["make test", "make all", "make lint"]);
    expect(commands({ makefile: "clean:\n" })).toEqual([null, null, null]);
    expect(commands({ names: ["go.mod"] })[0]).toBe("go test ./...");
    expect(commands({ names: ["Cargo.toml"] })[0]).toBe("cargo test");
  });
});

describe("commandProblem", () => {
  const here = files({ packageJson: pkg({ test: "x" }), makefile: "build:\n" });

  test("finds a script or a target that the project lacks", () => {
    expect(commandProblem("npm run check", here)).toBe("package.json has no script check");
    expect(commandProblem("make test", here)).toBe("the Makefile has no target test");
    expect(commandProblem("npm test", files({}))).toBe("package.json has no script test");
  });

  test("says nothing about what exists or what it cannot know", () => {
    const fine = [
      "npm test",
      "npm run test -- --ci",
      "make build",
      "bun test",
      "pnpm -r test",
      "tox",
    ];
    expect(fine.map((command) => commandProblem(command, here))).toEqual(fine.map(() => null));
  });

  test("reads the commands of a guide", () => {
    expect(guideCommands("- Test: `a b`\n- Build: none found\n- Lint: `c`")).toEqual(["a b", "c"]);
  });
});
