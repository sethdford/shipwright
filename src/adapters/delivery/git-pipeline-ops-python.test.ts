import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitPipelineOps } from "./git-pipeline-ops";
import { pytestCmd } from "./python-tests";

let env: TestEnv | null = null;
afterEach(() => env?.cleanup());

function repo(...files: string[]): string {
  env?.cleanup();
  env = createTestEnv();
  for (const name of files) {
    mkdirSync(dirname(join(env.root, name)), { recursive: true });
    writeFileSync(join(env.root, name), name === "pyproject.toml" ? "[tool.ruff]\n" : "");
  }
  return env.root;
}

const ops = () => new GitPipelineOps(new BunProcessRunner(), {});

describe("Python project detection", () => {
  test("any usual Python project file gives pytest", async () => {
    for (const file of ["pytest.ini", "pyproject.toml", "setup.cfg", "tox.ini", "setup.py"]) {
      expect(await ops().detectTestCmd(repo(file))).toBe("pytest");
    }
  });

  test("a project with its own environment is tested with it, on the code of its own folder", async () => {
    const python = ".venv/bin/python";
    expect(await ops().detectTestCmd(repo("setup.py", python))).toBe(
      "env PYTHONPATH=. .venv/bin/python -m pytest",
    );
    expect(await ops().detectTestCmd(repo("setup.py", python, "src/a/__init__.py"))).toBe(
      "env PYTHONPATH=src .venv/bin/python -m pytest",
    );
  });

  test("the formatter comes from the project's environment when it is there", async () => {
    expect(await ops().detectFormatCmd(repo("pyproject.toml"))).toBe("ruff format .");
    expect(await ops().detectFormatCmd(repo("pyproject.toml", ".venv/bin/ruff"))).toBe(
      ".venv/bin/ruff format .",
    );
  });
});

describe("a package installed from the checkout itself", () => {
  /** Files with their text; `ROOT` stands for the checkout. */
  function project(files: Record<string, string>): string {
    env?.cleanup();
    env = createTestEnv();
    const { root } = env;
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text.replaceAll("ROOT", root));
    }
    return root;
  }
  const SITE = ".venv/lib/python3.13/site-packages";

  test("is tested from the copy, in a repository with several packages too", async () => {
    const root = project({
      "pyproject.toml": "",
      ".venv/bin/python": "",
      [`${SITE}/_editable_impl_a.pth`]: "ROOT/libs/a",
      [`${SITE}/__editable___b_finder.py`]:
        "MAPPING: dict[str, str] = {'b': 'ROOT/libs/b/src/b'}\n",
      [`${SITE}/other.pth`]: "/somewhere/else\nimport os; x = 'ROOT/no'\n",
    });
    expect(await ops().detectTestCmd(root)).toBe(
      "env PYTHONPATH=.:libs/a:libs/b/src .venv/bin/python -m pytest",
    );
  });

  test("is found in the packages of the Python in the PATH too", () => {
    const root = project({ "site/__editable__.x-1.pth": "ROOT/src\n" });
    expect(pytestCmd(root, [join(root, "site")])).toBe("env PYTHONPATH=src pytest");
    expect(pytestCmd(root, [])).toBe("pytest");
  });
});
