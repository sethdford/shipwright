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
