import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultShipwrightRoot } from "../adapters/delivery/build-delivery-runtime";
import { ScriptPatchHandoff } from "../adapters/delivery/git-patch-handoff";
import { GitPipelineOps } from "../adapters/delivery/git-pipeline-ops";
import { ScriptAcceptance } from "../adapters/delivery/script-acceptance";
import { FsTextArtifactStore } from "../adapters/delivery/text-artifact-store";
import { BashCommandRunner, testEnv } from "../adapters/process/bash-command-runner";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import {
  type PipelineBuildLoopRequest,
  type PipelinePorts,
  type PipelineTemplate,
  parsePipelineArgs,
  runPipelineCommand,
} from "../contexts/delivery";
import { err, ok } from "../shared/kernel/result";
import { createInMemoryDurability } from "./in-memory-durability";
import { createTestEnv, type TestEnv } from "./test-env";

// Real git, patch handoff, sandbox and `shipwright acceptance`; only the model is a stub.
const TIMEOUT = 120_000;
const TEST_PATH = "tests/slug.test.ts";
const TEMPLATE: PipelineTemplate = {
  name: "acceptance-e2e",
  description: "",
  defaults: {},
  stages: (["intake", "build", "test"] as const).map((id) => ({
    id,
    enabled: true,
    gate: "auto",
    config: {},
  })),
};

const answer = (expected: string) => `\`\`\`acceptance.json
{"criteria":[{"id":"AC-1","text":"slugify dashes words"}],"tests":[{"path":"${TEST_PATH}","criteria":["AC-1"]}]}
\`\`\`
\`\`\`${TEST_PATH}
import { expect, test } from "bun:test";
import * as slug from "../src/slug";
test("AC-1: dashes words", () => {
  expect((slug as Record<string, unknown>).version ?? 0).toBe(${expected});
});
\`\`\``;

let env: TestEnv;
let repo: string;
let procEnv: Record<string, string>;

const git = (...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: repo, env: procEnv });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};

/**
 * A `claude` on PATH that gives the same JSON answer every time. Counts the calls of the test writer, or
 * those of the second reader (ADR-0054), for whom that answer is no objection.
 */
function stubWriter(text: string): (who?: "writer" | "reader") => number {
  const bin = join(env.root, "bin");
  mkdirSync(bin, { recursive: true });
  const reply = {
    type: "result",
    result: text,
    total_cost_usd: 0.25,
    usage: { input_tokens: 100, output_tokens: 20 },
  };
  writeFileSync(join(bin, "reply.json"), JSON.stringify(reply));
  writeFileSync(
    join(bin, "claude"),
    `#!/usr/bin/env bash\nwho=writer\n[[ "$(cat)" == *"second reader"* ]] && who=reader\necho x >> "${bin}/$who"\ncat "${bin}/reply.json"\n`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return (who = "writer") =>
    existsSync(join(bin, who)) ? readFileSync(join(bin, who), "utf8").trim().split("\n").length : 0;
}

beforeEach(() => {
  env = createTestEnv();
  repo = join(env.root, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(env.root, "tmp"));
  procEnv = {
    PATH: `${join(env.root, "bin")}:${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
    HOME: env.home,
    TMPDIR: join(env.root, "tmp"),
    SHIPWRIGHT_STATE_DIR: env.stateDir,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  writeFileSync(join(repo, "package.json"), '{"name":"t","scripts":{"test":"bun test"}}\n');
  writeFileSync(join(repo, "src", "slug.ts"), "export const other = 1;\n");
  writeFileSync(
    join(repo, "src", "ok.test.ts"),
    'import { expect, test } from "bun:test";\ntest("ok", () => expect(1).toBe(1));\n',
  );
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@e", "commit", "-qm", "init");
});
afterEach(() => env.cleanup());

type Build = (dir: string, call: number) => void;

function makePorts(build: Build, requests: PipelineBuildLoopRequest[]): PipelinePorts {
  const runner = new BunProcessRunner();
  const scripts = join(defaultShipwrightRoot(), "scripts");
  const unused = async () => err({ kind: "failed" as const, message: "unused" });
  return {
    durability: createInMemoryDurability(() => Date.now()),
    agent: { decide: unused, runTask: unused } as unknown as PipelinePorts["agent"],
    git: new GitPipelineOps(runner, procEnv),
    commands: new BashCommandRunner(runner, testEnv(procEnv)),
    handoff: new ScriptPatchHandoff(runner, procEnv, scripts),
    acceptance: new ScriptAcceptance(runner, procEnv, join(scripts, "lib")),
    loopRunner: {
      runBuildLoop: async (req) => {
        requests.push(req);
        build(req.repoDir, requests.length);
        return ok({ output: "LOOP_COMPLETE", costUsd: 1 });
      },
    },
    githubReader: { isAvailable: async () => false, getIssue: unused },
    githubWriter: {} as PipelinePorts["githubWriter"],
    artifacts: new FsTextArtifactStore(),
    templates: {
      find: async () => ok({ path: "t.json", template: TEMPLATE }),
      list: async () => ok([TEMPLATE]),
    },
    costs: { record: async () => {} },
    preflight: { check: async () => ok(undefined) },
    now: () => Date.now(),
    cwd: () => repo,
  };
}

async function start(build: Build, ...flags: string[]) {
  const cmd = parsePipelineArgs([
    "start",
    ...["--goal", "Add a version", "--local", "--skip-gates", "--test-cmd", "bun test src"],
    ...flags,
  ]);
  if (!cmd.ok) throw new Error(cmd.error);
  const lines: string[] = [];
  const requests: PipelineBuildLoopRequest[] = [];
  const res = await runPipelineCommand(cmd.value, makePorts(build, requests), (l) => lines.push(l));
  return { status: res.ok ? res.value.status : res.error.message, out: lines.join("\n"), requests };
}

const implement = (dir: string) =>
  writeFileSync(
    join(dir, "src", "slug.ts"),
    "export const other = 1;\nexport const version = 2;\n",
  );
const weaken = (dir: string) =>
  writeFileSync(
    join(dir, TEST_PATH),
    'import { expect, test } from "bun:test";\ntest("AC-1", () => expect(1).toBe(1));\n',
  );

describe("pipeline acceptance tests, end to end", () => {
  test(
    "locks red tests before the build and passes once they are green",
    async () => {
      const calls = stubWriter(answer("2"));
      const r = await start(implement);
      expect(r.out).toContain("Acceptance tests proven red and locked: AC-1");
      expect(r.out).toContain("Acceptance tests pass");
      expect(r.status).toBe("complete");
      expect(calls()).toBe(1);
      expect(calls("reader")).toBe(1);
      expect(r.requests[0]?.lockedTests).toEqual([TEST_PATH]);
      // The loop gets the lock, and with it the gate that its own test command does not include.
      const lockFile = r.requests[0]?.lockFile ?? "";
      const lib = join(defaultShipwrightRoot(), "scripts", "lib");
      const locked = new ScriptAcceptance(new BunProcessRunner(), procEnv, lib);
      expect(await locked.runLocked(repo, lockFile, 30_000)).toMatchObject({
        value: { passed: true },
      });
      writeFileSync(join(repo, "src", "slug.ts"), "export const other = 1;\n");
      const broken = await locked.runLocked(repo, lockFile, 30_000);
      expect(broken).toMatchObject({ value: { passed: false } });
      expect(broken.ok && broken.value.output).toContain(TEST_PATH);
      git("checkout", "-q", "--", "src/slug.ts");
      expect(r.requests[0]?.goal).toContain("ACCEPTANCE TESTS (spec-first, locked)");
      const log = git("log", "--reverse", "--format=%s", "main..HEAD").split("\n");
      expect(log).toEqual(["test: acceptance tests (AC-1)", "build: Add a version"]);
    },
    TIMEOUT,
  );

  test(
    "a weakened test fails the stage, is restored, and the next build cycle can pass",
    async () => {
      const calls = stubWriter(answer("2"));
      const r = await start(
        (dir, call) => (call === 1 ? weaken(dir) : implement(dir)),
        "--self-heal",
        "1",
      );
      expect(r.out).toContain("locked acceptance test was modified");
      expect(r.out).toContain("Self-healing cycle 1/1");
      expect(r.status).toBe("complete");
      expect(calls()).toBe(1);
      expect(r.requests[1]?.goal).toContain("ACCEPTANCE GATE FAILED");
      expect(readFileSync(join(repo, TEST_PATH), "utf8")).toContain("toBe(2)");
      expect(git("status", "--porcelain", "--untracked-files=no")).toBe("");
      expect(git("log", "--format=%s")).toContain("test: restore the locked acceptance tests");
    },
    TIMEOUT,
  );

  test(
    "an unfinished build fails even though the test command itself passes",
    async () => {
      stubWriter(answer("2"));
      const r = await start(
        (dir) => writeFileSync(join(dir, "src", "extra.ts"), "export {};\n"),
        "--self-heal",
        "0",
      );
      expect(r.status).toBe("failed");
      expect(r.out).toContain("ACCEPTANCE GATE FAILED");
    },
    TIMEOUT,
  );

  test(
    "tests that already pass stop an enforce run before any build, and only warn in warn mode",
    async () => {
      procEnv.SW_ACCEPTANCE_ATTEMPTS = "2";
      const calls = stubWriter(answer("0"));
      const enforced = await start(implement);
      expect(enforced.status).toBe("failed");
      expect(enforced.requests).toHaveLength(0);
      expect(enforced.out).toContain("the test already passes");
      expect(calls()).toBe(2);
      expect(git("log", "--format=%s", "main..HEAD")).toBe("");
      const warned = await start(implement, "--acceptance", "warn");
      expect(warned.requests).toHaveLength(1);
      expect(warned.requests[0]?.lockFile).toBeUndefined();
      expect(warned.status).toBe("complete");
    },
    TIMEOUT,
  );

  test(
    "--acceptance off writes and runs nothing",
    async () => {
      const calls = stubWriter(answer("2"));
      const r = await start(implement, "--acceptance", "off");
      expect(calls()).toBe(0);
      expect(r.requests[0]?.lockedTests).toBeUndefined();
    },
    TIMEOUT,
  );
});
