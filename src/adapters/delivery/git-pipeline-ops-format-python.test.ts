import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitPipelineOps } from "./git-pipeline-ops";

let env: TestEnv | null = null;
afterEach(() => env?.cleanup());

function repo(files: Record<string, string>): string {
  env = createTestEnv();
  for (const [name, body] of Object.entries(files)) writeFileSync(join(env.root, name), body);
  return env.root;
}

const detect = (dir: string) => new GitPipelineOps(new BunProcessRunner(), {}).detectFormatCmd(dir);

describe("detectFormatCmd for Python", () => {
  test("AC-1: [tool.ruff] in pyproject.toml gives ruff format .", async () => {
    expect(await detect(repo({ "pyproject.toml": "[tool.ruff]\nline-length = 100\n" }))).toBe(
      "ruff format .",
    );
    env?.cleanup();
    expect(
      await detect(repo({ "pyproject.toml": "[project]\nname='x'\n[tool.ruff.lint]\n" })),
    ).toBe("ruff format .");
  });

  test("AC-2: [tool.black] in pyproject.toml gives black .", async () => {
    expect(await detect(repo({ "pyproject.toml": "[tool.black]\nline-length = 100\n" }))).toBe(
      "black .",
    );
    env?.cleanup();
    expect(await detect(repo({ "pyproject.toml": "[project]\nname='x'\n[tool.black]\n" }))).toBe(
      "black .",
    );
  });

  test("AC-3: both sections give ruff format .", async () => {
    expect(await detect(repo({ "pyproject.toml": "[tool.black]\n\n[tool.ruff]\n" }))).toBe(
      "ruff format .",
    );
    env?.cleanup();
    expect(await detect(repo({ "pyproject.toml": "[tool.ruff]\n\n[tool.black]\n" }))).toBe(
      "ruff format .",
    );
  });

  test("AC-4: a pyproject.toml with neither section gives an empty string", async () => {
    expect(await detect(repo({ "pyproject.toml": "[project]\nname = 'x'\n" }))).toBe("");
    env?.cleanup();
    expect(await detect(repo({ "pyproject.toml": "[tool.pytest.ini_options]\n" }))).toBe("");
  });
});
