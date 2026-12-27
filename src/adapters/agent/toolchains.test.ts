import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { sandboxFor } from "./agent-permissions";
import { agentEnv } from "./agent-sdk-runner";
import { GRADLE_FOLDERS, makeBuildCaches, TOOLCHAIN_VARS, toolchainAccess } from "./toolchains";

let env: TestEnv | null = null;
afterEach(() => env?.cleanup());

/** What the container images of SWE-rebench set. */
const IMAGE = {
  HOME: "/root",
  CARGO_HOME: "/workspace/.cargo",
  GOCACHE: "/workspace/.cache/go-build",
  GOMODCACHE: "/workspace/go/pkg/mod",
  GRADLE_USER_HOME: "/workspace/.gradle",
  RUSTUP_HOME: "/usr/local/rustup",
};

describe("toolchain folders", () => {
  test("an agent hears where the tools are, from both runners", () => {
    expect(agentEnv(IMAGE)).toMatchObject(IMAGE);
    const script = readFileSync(
      join(import.meta.dir, "../../../scripts/lib/agent-exec.sh"),
      "utf8",
    );
    const passed = script.slice(script.indexOf("_sw_agent_pass PATH"));
    for (const name of TOOLCHAIN_VARS) expect(passed).toMatch(new RegExp(`\\b${name}\\b`));
  });

  test("its sandbox may read the tools and write only the build caches", () => {
    const { allowRead, allowWrite } = toolchainAccess(IMAGE);
    expect(allowRead).toContain("/usr/local/rustup");
    expect(allowRead).toContain("/workspace/.cargo/registry");
    expect(allowWrite).toEqual([
      "/workspace/.cache/go-build",
      ...GRADLE_FOLDERS.map((f) => `/workspace/.gradle/${f}`),
    ]);
    expect(allowWrite).not.toContain("/workspace/.gradle/init.d");
    const files = sandboxFor(["Bash"], IMAGE).filesystem;
    expect(files?.allowWrite).toContain("/workspace/.gradle/caches");
    expect(files?.denyRead).toContain("~/.ssh");
  });

  test("the files that can hold a sign-in stay closed", () => {
    const { allowRead, denyRead } = toolchainAccess(IMAGE);
    expect(denyRead).toContain("/workspace/.cargo/credentials.toml");
    expect(denyRead).toContain("/workspace/.gradle/gradle.properties");
    expect(allowRead).not.toContain("/workspace/.cargo");
    expect(allowRead).not.toContain("/workspace/.gradle");
  });

  test("a variable that names the home folder, one above it or no full path opens nothing", () => {
    for (const RUSTUP_HOME of ["/home/dana", "/home", "/", "rust", ""]) {
      expect(toolchainAccess({ HOME: "/home/dana", RUSTUP_HOME }).allowRead).toEqual([]);
    }
  });
});

describe("makeBuildCaches", () => {
  test("makes the usual folder for a Go project, and nothing for another", () => {
    env = createTestEnv();
    const home = join(env.root, "fresh");
    makeBuildCaches({ HOME: home }, env.root, "linux");
    expect(existsSync(home)).toBe(false);
    writeFileSync(join(env.root, "go.mod"), "module x\n");
    makeBuildCaches({ HOME: home }, env.root, "linux");
    expect(existsSync(join(home, ".cache/go-build"))).toBe(true);
  });

  test("makes the folder that GOCACHE names", () => {
    env = createTestEnv();
    const GOCACHE = join(env.root, "elsewhere/go");
    makeBuildCaches({ GOCACHE }, env.root);
    expect(existsSync(GOCACHE)).toBe(true);
  });

  test("makes every folder that Gradle writes for a Gradle project, and never its init.d", () => {
    env = createTestEnv();
    writeFileSync(join(env.root, "gradlew"), "");
    const named = join(env.root, "gradle-home");
    makeBuildCaches({ HOME: env.root, GRADLE_USER_HOME: named }, env.root, "linux");
    makeBuildCaches({ HOME: env.root }, env.root, "linux");
    for (const home of [named, join(env.root, ".gradle")]) {
      expect(GRADLE_FOLDERS.filter((f) => !existsSync(join(home, f)))).toEqual([]);
      expect(existsSync(join(home, "init.d"))).toBe(false);
    }
  });

  test("the bash jail opens the same Gradle folders", () => {
    const script = readFileSync(
      join(import.meta.dir, "../../../scripts/lib/test-sandbox.sh"),
      "utf8",
    );
    expect(script).toContain(`for f in ${GRADLE_FOLDERS.join(" ")}; do`);
  });
});
