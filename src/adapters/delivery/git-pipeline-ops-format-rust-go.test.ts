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

describe("detectFormatCmd for Rust and Go", () => {
  test("AC-1: only Cargo.toml gives cargo fmt", async () => {
    expect(await ops().detectFormatCmd(repo({ "Cargo.toml": "" }))).toBe("cargo fmt");
    env?.cleanup();
    expect(await ops().detectFormatCmd(repo({ "Cargo.toml": "[package]\nname=\"x\"\n" }))).toBe(
      "cargo fmt",
    );
  });

  test("AC-2: only go.mod gives gofmt -w .", async () => {
    expect(await ops().detectFormatCmd(repo({ "go.mod": "" }))).toBe("gofmt -w .");
    env?.cleanup();
    expect(await ops().detectFormatCmd(repo({ "go.mod": "module x\n" }))).toBe("gofmt -w .");
  });

  test("AC-3: package.json format script wins over Cargo.toml and go.mod", async () => {
    const dir = repo({
      "package.json": '{"scripts":{"format":"x"}}',
      "bun.lock": "",
      "Cargo.toml": "",
    });
    expect(await ops().detectFormatCmd(dir)).toBe("bun run format");
    env?.cleanup();
    const dir2 = repo({
      "package.json": '{"scripts":{"format":"x"}}',
      "bun.lock": "",
      "go.mod": "",
    });
    expect(await ops().detectFormatCmd(dir2)).toBe("bun run format");
  });

  test("AC-3: package.json without a format script falls through to Cargo.toml", async () => {
    const dir = repo({ "package.json": '{"scripts":{"test":"x"}}', "Cargo.toml": "" });
    expect(await ops().detectFormatCmd(dir)).toBe("cargo fmt");
  });

  test("AC-3: Cargo.toml wins over go.mod", async () => {
    expect(await ops().detectFormatCmd(repo({ "Cargo.toml": "", "go.mod": "" }))).toBe("cargo fmt");
  });

  test("AC-4: an empty directory gives an empty string", async () => {
    expect(await ops().detectFormatCmd(repo({}))).toBe("");
  });
});
