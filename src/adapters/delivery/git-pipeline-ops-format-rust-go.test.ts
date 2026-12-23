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

describe("detectFormatCmd for Rust and Go", () => {
  test("AC-1: Cargo.toml alone gives cargo fmt", async () => {
    expect(await detect(repo({ "Cargo.toml": '[package]\nname = "x"\n' }))).toBe("cargo fmt");
    env?.cleanup();
    expect(await detect(repo({ "Cargo.toml": "" }))).toBe("cargo fmt");
  });

  test("AC-2: go.mod alone gives gofmt -w .", async () => {
    expect(await detect(repo({ "go.mod": "module example.com/x\n" }))).toBe("gofmt -w .");
    env?.cleanup();
    expect(await detect(repo({ "go.mod": "" }))).toBe("gofmt -w .");
  });

  test("AC-3: package.json format script wins over Cargo.toml and go.mod", async () => {
    const pkg = '{"scripts":{"format":"biome check --write ."}}';
    expect(await detect(repo({ "package.json": pkg, "bun.lock": "", "Cargo.toml": "" }))).toBe(
      "bun run format",
    );
    env?.cleanup();
    expect(
      await detect(repo({ "package.json": pkg, "bun.lock": "", "Cargo.toml": "", "go.mod": "" })),
    ).toBe("bun run format");
  });

  test("AC-4: an empty directory gives an empty string", async () => {
    expect(await detect(repo({}))).toBe("");
  });
});
