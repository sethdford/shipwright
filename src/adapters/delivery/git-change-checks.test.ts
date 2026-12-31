import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditDiffIntegrity, detectSecretLeak } from "../../contexts/delivery";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitLoopOps } from "./git-loop-ops";
import { GitPipelineOps } from "./git-pipeline-ops";
import { buildFrontierIntelligenceHooks } from "./pipeline-frontier-adapters";

const TOKEN = `ghp_${"a1B2".repeat(9)}`;
let env: TestEnv;
let repo: string;
const vars = () => ({ PATH: "/usr/local/bin:/usr/bin:/bin", HOME: env.home });

function git(...args: string[]): string {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: repo,
    env: vars(),
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.toString();
}
const write = (path: string, text: string) => writeFileSync(join(repo, path), text);

beforeEach(() => {
  env = createTestEnv();
  repo = join(env.root, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", "master");
  write("a.ts", "export const a = 1;\n");
  write("package.json", '{"scripts":{"test":"bun test"}}');
  git("add", "-A");
  git("commit", "-qm", "init");
});
afterEach(() => env.cleanup());

describe("GitLoopOps sees new files", () => {
  test("a new file counts as progress and its secrets are found, without touching the index", async () => {
    const ops = new GitLoopOps(new BunProcessRunner(), vars());
    write("new.ts", `export const t = "${TOKEN}";\nexport const b = 2;\n`);
    mkdirSync(join(repo, ".claude"));
    write(".claude/loop-state.md", "the loop's own file\n");

    expect(await ops.diffStatInsertions(repo)).toBe(2);
    const diff = await ops.diffText(repo);
    expect(detectSecretLeak(diff)).toEqual(["github token"]);
    expect(diff).not.toContain("loop-state.md");
    expect(git("status", "--porcelain")).toBe("?? .claude/\n?? new.ts\n");
  });

  test("edits, staged files and deletions still count", async () => {
    const ops = new GitLoopOps(new BunProcessRunner(), vars());
    write("a.ts", "export const a = 2;\n");
    write("staged.ts", "export {};\n");
    git("add", "staged.ts");
    git("rm", "-q", "package.json");
    expect(await ops.diffStatInsertions(repo)).toBe(4);
  });
});

describe("GitPipelineOps base branch", () => {
  test("a base that only exists on origin is used, and a missing one resolves to null", async () => {
    const ops = new GitPipelineOps(new BunProcessRunner(), vars());
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-qb", "work");
    write("a.test.ts", 'test.skip("later", () => {});\n');
    git("add", "-A");
    git("commit", "-qm", "work");

    expect(await ops.resolveBase(repo, "main")).toBe("origin/main");
    expect(await ops.countedSize(repo, "main")).toEqual({ files: 0, lines: 0 });
    expect(auditDiffIntegrity(await ops.diffText(repo, "main")).passed).toBe(false);
    expect(await ops.resolveBase(repo, "nope")).toBeNull();
  });
});

describe("selectFastTestCmd", () => {
  const select = () =>
    buildFrontierIntelligenceHooks(
      vars(),
      createInMemoryDurability(() => 0),
      new BunProcessRunner(),
    ).selectFastTestCmd?.(repo, "master");
  const commitTest = (name: string) => {
    git("checkout", "-qb", "work");
    for (let i = 0; i < 5; i++) write(`other${i}.test.ts`, "");
    git("add", "-A");
    git("commit", "-qm", "others");
    git("branch", "-f", "master");
    write(name, "");
    git("add", "-A");
    git("commit", "-qm", "one");
  };

  test("runs only the affected test", async () => {
    commitTest("b.test.ts");
    expect(await select()).toBe("bun test b.test.ts");
  });

  test("a file name the shell would run falls back to the full suite", async () => {
    commitTest("$(touch pwned).test.ts");
    expect(await select()).toBeUndefined();
  });

  test("a repository that does not use bun test keeps its own command", async () => {
    write("package.json", '{"scripts":{"test":"vitest run"}}');
    commitTest("b.test.ts");
    expect(await select()).toBeUndefined();
  });
});
