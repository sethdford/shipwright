import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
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
