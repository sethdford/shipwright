import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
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

const ops = () => new GitPipelineOps(new BunProcessRunner(), {});

describe("detectFormatCmd", () => {
  test("names the repo's format script with its package manager", async () => {
    const dir = repo({
      "package.json": '{"scripts":{"format":"biome check --write ."}}',
      "bun.lock": "",
    });
    expect(await ops().detectFormatCmd(dir)).toBe("bun run format");
  });

  test("finds nothing without a format script, without package.json, or with a broken one", async () => {
    expect(await ops().detectFormatCmd(repo({ "package.json": '{"scripts":{"test":"x"}}' }))).toBe(
      "",
    );
    env?.cleanup();
    expect(await ops().detectFormatCmd(repo({}))).toBe("");
    env?.cleanup();
    expect(await ops().detectFormatCmd(repo({ "package.json": "{" }))).toBe("");
  });

  test("falls through to Rust or Go when package.json has no format script", async () => {
    const pkg = '{"scripts":{"test":"x"}}';
    expect(await ops().detectFormatCmd(repo({ "package.json": pkg, "Cargo.toml": "" }))).toBe(
      "cargo fmt",
    );
    env?.cleanup();
    expect(await ops().detectFormatCmd(repo({ "package.json": "{", "go.mod": "" }))).toBe(
      "gofmt -w .",
    );
  });
});

describe("detectGenerateCmd", () => {
  const pkg = '{"scripts":{"generate":"x"}}';
  const marked = {
    "package.json": pkg,
    "cli.md": "",
    ".gitattributes": "cli.md linguist-generated",
  };

  test.each([
    ["marks what it generates", marked, "npm run generate"],
    ["marks nothing", { ...marked, ".gitattributes": "" }, ""],
    ["has no such script", { ...marked, "package.json": "{}" }, ""],
  ])("for a repo that %s", async (_which, files, cmd) => {
    const dir = repo(files);
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["add", "."], { cwd: dir });
    expect(await ops().detectGenerateCmd(dir)).toBe(cmd);
  });
});

test("detectBuildCheckCmd names the repo's check:build script, or nothing", async () => {
  const pkg = '{"scripts":{"check:build":"x"}}';
  expect(await ops().detectBuildCheckCmd(repo({ "package.json": pkg, "bun.lock": "" }))).toBe(
    "bun run check:build",
  );
  env?.cleanup();
  expect(await ops().detectBuildCheckCmd(repo({ "package.json": "{}" }))).toBe("");
});

describe("detectTestRulesCmd", () => {
  test("names the repo's arch:tests script with its package manager", async () => {
    const pkg = '{"scripts":{"arch:tests":"bun tools/test-rules/test-rules.ts"}}';
    expect(await ops().detectTestRulesCmd(repo({ "package.json": pkg, "bun.lock": "" }))).toBe(
      "bun run arch:tests",
    );
    env?.cleanup();
    expect(await ops().detectTestRulesCmd(repo({ "package.json": pkg }))).toBe(
      "npm run arch:tests",
    );
  });

  test("finds nothing without the script, without package.json, or with a broken one", async () => {
    expect(
      await ops().detectTestRulesCmd(repo({ "package.json": '{"scripts":{"arch":"x"}}' })),
    ).toBe("");
    env?.cleanup();
    expect(await ops().detectTestRulesCmd(repo({}))).toBe("");
    env?.cleanup();
    expect(await ops().detectTestRulesCmd(repo({ "package.json": "{" }))).toBe("");
  });
});

describe("countLike", () => {
  test("counts the tracked files of the same kinds", async () => {
    const dir = repo({ "a.py": "", "b.py": "", "c.md": "", "new.py": "" });
    const runner = new BunProcessRunner();
    for (const args of [
      ["init", "-q"],
      ["add", "a.py", "b.py", "c.md"],
    ])
      await runner.run({ argv: ["git", "-C", dir, ...args], timeoutMs: 10_000 });
    expect(await ops().countLike(dir, ["a.py"])).toBe(2);
    expect(await ops().countLike(dir, ["a.py", "c.md"])).toBe(3);
    expect(await ops().countLike(dir, [])).toBe(0);
  });
});
