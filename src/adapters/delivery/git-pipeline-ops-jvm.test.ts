import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitPipelineOps } from "./git-pipeline-ops";

let env: TestEnv | null = null;
afterEach(() => env?.cleanup());

function testCmdOf(...files: string[]): Promise<string> {
  env?.cleanup();
  env = createTestEnv();
  for (const name of files) writeFileSync(join(env.root, name), "");
  return new GitPipelineOps(new BunProcessRunner(), {}).detectTestCmd(env.root);
}

describe("Java project detection", () => {
  test("Maven, with the project's wrapper when it has one", async () => {
    expect(await testCmdOf("pom.xml")).toBe("mvn -B -ntp --fail-at-end test");
    expect(await testCmdOf("pom.xml", "mvnw", "Makefile")).toBe(
      "./mvnw -B -ntp --fail-at-end test",
    );
  });

  test("Gradle, in Groovy or Kotlin", async () => {
    expect(await testCmdOf("build.gradle")).toBe("gradle --console=plain --continue test");
    expect(await testCmdOf("settings.gradle.kts", "gradlew")).toBe(
      "./gradlew --console=plain --continue test",
    );
  });
});

// TypeScript's Go port: npm was not there, and `npm test` could not say anything about a right change.
describe("a package.json beside another toolchain", () => {
  const cmdWith = async (path: string, ...files: string[]) => {
    env = createTestEnv();
    writeFileSync(join(env.root, "package.json"), '{"scripts":{"test":"hereby test"}}');
    for (const name of files) writeFileSync(join(env.root, name), "");
    return new GitPipelineOps(new BunProcessRunner(), { PATH: path }).detectTestCmd(env.root);
  };

  test("counts only when its package manager is installed", async () => {
    expect(await cmdWith("/nowhere", "go.mod")).toBe("go test ./...");
    // Nothing else is known, so the message about the missing program is the best answer.
    expect(await cmdWith("/nowhere")).toBe("npm test");
    const tools = createTestEnv();
    const bin = join(tools.root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), "#!/bin/sh\n", { mode: 0o755 });
    expect(await cmdWith(bin, "go.mod")).toBe("npm test");
    tools.cleanup();
  });
});
