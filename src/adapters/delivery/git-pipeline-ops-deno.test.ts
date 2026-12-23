import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitPipelineOps } from "./git-pipeline-ops";

let env: TestEnv | null = null;
afterEach(() => env?.cleanup());

function repo(files: Record<string, string>): string {
  env?.cleanup();
  env = createTestEnv();
  for (const [name, body] of Object.entries(files)) writeFileSync(join(env.root, name), body);
  return env.root;
}

const ops = () => new GitPipelineOps(new BunProcessRunner(), {});
const testCmd = (dir: string) => ops().detectTestCmd(dir);
const fmtCmd = (dir: string) => ops().detectFormatCmd(dir);

describe("Deno project detection", () => {
  test("AC-1: deno.json or deno.jsonc alone gives deno test", async () => {
    expect(await testCmd(repo({ "deno.json": "{}" }))).toBe("deno test");
    expect(await testCmd(repo({ "deno.jsonc": "{}" }))).toBe("deno test");
  });

  test("AC-2: deno.json or deno.jsonc alone gives deno fmt", async () => {
    expect(await fmtCmd(repo({ "deno.json": "{}" }))).toBe("deno fmt");
    expect(await fmtCmd(repo({ "deno.jsonc": "{}" }))).toBe("deno fmt");
  });

  test("AC-3: package.json scripts win over deno.json", async () => {
    expect(await testCmd(repo({ "deno.json": "{}" }))).toBe("deno test");
    const pkg = '{"scripts":{"test":"x","format":"y"}}';
    const dir = repo({ "package.json": pkg, "bun.lock": "", "deno.json": "{}" });
    expect(await testCmd(dir)).toBe("bun run test");
    expect(await fmtCmd(dir)).toBe("bun run format");
  });

  test("AC-3: package.json without scripts plus deno.json does not pick Deno", async () => {
    expect(await fmtCmd(repo({ "deno.json": "{}" }))).toBe("deno fmt");
    const dir = repo({ "package.json": "{}", "deno.json": "{}" });
    expect(await testCmd(dir)).toBe("");
    expect(await fmtCmd(dir)).toBe("");
    const dir2 = repo({ "package.json": "{}", "deno.jsonc": "{}" });
    expect(await testCmd(dir2)).toBe("");
    expect(await fmtCmd(dir2)).toBe("");
  });

  test("AC-4: an empty directory gives an empty string from both", async () => {
    expect(await testCmd(repo({ "deno.json": "{}" }))).toBe("deno test");
    const dir = repo({});
    expect(await testCmd(dir)).toBe("");
    expect(await fmtCmd(dir)).toBe("");
  });
});
