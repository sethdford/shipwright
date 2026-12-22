import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildFrontierIntelligenceHooks } from "../adapters/delivery/pipeline-frontier-adapters";
import { SqliteDurability } from "../adapters/durability/sqlite";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import { DurabilityMemoryStore } from "../adapters/state/durability-memory-store";
import {
  type PipelineBuildLoopRequest,
  type PipelinePorts,
  type PipelineTemplate,
  parsePipelineArgs,
  runPipelineCommand,
} from "../contexts/delivery";
import { err, ok } from "../shared/kernel/result";
import { fakeAcceptance } from "./fake-acceptance";
import { createTestEnv, type TestEnv } from "./test-env";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

const TEMPLATE: PipelineTemplate = {
  name: "frontier",
  description: "Frontier E2E test template",
  stages: [
    { id: "intake", enabled: true, gate: "auto", config: {} },
    { id: "plan", enabled: true, gate: "auto", config: {} },
    { id: "build", enabled: true, gate: "auto", config: {} },
    { id: "test", enabled: true, gate: "auto", config: {} },
    { id: "compound_quality", enabled: true, gate: "auto", config: {} },
  ],
  defaults: { test_cmd: "echo ok" },
};

function makeFakePorts(
  db: SqliteDurability,
  repoRoot: string,
  envVars: Readonly<Record<string, string | undefined>>,
  opts: {
    readonly buildCalls: PipelineBuildLoopRequest[];
    readonly planPrompts: string[];
    readonly appliedNodes: string[];
    readonly failBuild?: boolean;
  },
): PipelinePorts {
  const files = new Map<string, string>();
  let cloneIdx = 0;
  let clock = 1_700_000_000_000;
  const hooks = buildFrontierIntelligenceHooks(envVars, db, new BunProcessRunner());
  return {
    durability: db,
    agent: {
      decide: async () =>
        err({
          kind: "aborted",
          message: "unused",
          usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0 },
        }),
      runTask: async (req) => {
        opts.planPrompts.push(req.data ?? "");
        return ok({
          summary:
            "# Plan\n## Task Checklist\n- [ ] Build tasks\n## Definition of Done\n- Tests pass",
          turns: 1,
          sessionId: "sess-1",
          usage: { inputTokens: 10, outputTokens: 20, costUsd: 0.01, durationMs: 5 },
          durationMs: 5,
        });
      },
    },
    commands: {
      run: async () =>
        ok({ passed: true, exitCode: 0, timedOut: false, tail: "all passed", durationMs: 5 }),
    },
    git: {
      isGitRepo: async () => true,
      repoRoot: async () => ok(repoRoot),
      currentBranch: async () => ok("feat/frontier"),
      headSha: async () => ok("abc1234"),
      checkoutNewBranch: async () => ok(undefined),
      checkoutBranch: async () => ok(undefined),
      detectTestCmd: async () => "echo ok",
      diffStat: async () => "2 files changed",
      diffText: async (dir) => {
        const tag = dir.endsWith("-1") ? "src/a.ts" : "src/b.ts";
        return `diff --git a/${tag} b/${tag}\n--- /dev/null\n+++ b/${tag}\n@@ -0,0 +1 @@\n+export const x = 1;\n`;
      },
    },
    handoff: {
      prepare: async () => ok(`${repoRoot}/.clone-${++cloneIdx}`),
      exportAndApply: async (_repo, _base, agentDir) => {
        opts.appliedNodes.push(agentDir);
        return ok({ applied: true, sha: "def5678" });
      },
      cleanup: async () => {},
    },
    githubReader: {
      isAvailable: async () => false,
      getIssue: async () => err({ kind: "not_found", message: "offline" }),
    },
    githubWriter: {
      createPullRequest: async () => ok({ url: "https://example.test/pr/1", action: "done" }),
      commentOnIssue: async () => ok("done"),
      editIssueLabels: async () => ok("done"),
      pushBranch: async () => ok("done"),
    },
    artifacts: {
      read: async (p) =>
        files.has(p) ? ok(files.get(p) ?? "") : err({ kind: "not_found", message: p }),
      write: async (p, content) => {
        files.set(p, content);
        return ok(undefined);
      },
      exists: async (p) => files.has(p),
      list: async () => ok([]),
      remove: async (p) => {
        files.delete(p);
        return ok(undefined);
      },
    },
    templates: {
      find: async () => ok({ path: "frontier.json", template: TEMPLATE }),
      list: async () => ok([TEMPLATE]),
    },
    acceptance: fakeAcceptance(),
    loopRunner: {
      runBuildLoop: async (req) => {
        opts.buildCalls.push(req);
        if (opts.failBuild) return err({ kind: "failed", message: "compile error in module" });
        return ok({ output: `built ${req.repoDir}`, costUsd: 0.05 });
      },
    },
    costs: { record: async () => {} },
    preflight: { check: async () => ok(undefined) },
    intelligence: {
      gateUntrusted: () => ({ allowed: true }),
      ...hooks,
      selectFastTestCmd: async () => "bun test src/a.test.ts",
    },
    now: () => (clock += 100),
    cwd: () => repoRoot,
  };
}

describe("Live Pipeline Frontier E2E", () => {
  test("injects recalled DurabilityMemoryStore lessons, runs parallel TaskDag waves with hidden holdouts, passes factory eval gate, and records failure lessons", async () => {
    env = createTestEnv();
    const repoRoot = join(env.root, "repo");
    const artDir = join(repoRoot, ".claude", "pipeline-artifacts");
    const holdoutDir = join(repoRoot, ".claude", "holdouts");
    mkdirSync(artDir, { recursive: true });
    mkdirSync(holdoutDir, { recursive: true });

    writeFileSync(
      join(artDir, "task-dag.json"),
      JSON.stringify({
        tasks: [
          {
            id: "t1",
            title: "Implement module A",
            description: "Create a.ts",
            dependsOn: [],
            ownedPaths: ["src/a.ts"],
          },
          {
            id: "t2",
            title: "Implement module B",
            description: "Create b.ts",
            dependsOn: [],
            ownedPaths: ["src/b.ts"],
          },
        ],
      }),
    );
    writeFileSync(
      join(holdoutDir, "hidden.test.ts"),
      'import { expect, test } from "bun:test"; test("holdout passes", () => expect(2 + 2).toBe(4));\n',
    );
    writeFileSync(
      join(artDir, "factory-eval.json"),
      JSON.stringify({
        candidateRuns: [
          {
            caseId: "c1",
            passed: true,
            attemptsUsed: 1,
            selfHealCycles: 0,
            holdoutPassed: true,
            costUsd: 0.2,
            leadTimeMs: 1000,
          },
        ],
      }),
    );

    using db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const memStore = new DurabilityMemoryStore(db);
    await memStore.recordFeedback({
      id: "prior-inc-1",
      kind: "production_incident",
      areaPrefix: "src/",
      symptom: "Missing null check",
      preventiveRule: "Always guard nullable ports before calling them",
      labels: ["frontier"],
      occurredAt: "2026-12-17T00:00:00Z",
    });

    const buildCalls: PipelineBuildLoopRequest[] = [];
    const planPrompts: string[] = [];
    const appliedNodes: string[] = [];
    const logs: string[] = [];
    const envVars = {
      HOME: env.home,
      SHIPWRIGHT_STATE_DIR: env.stateDir,
      PATH: `${join(process.execPath, "..")}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`,
      SHIPWRIGHT_FACTORY_EVAL: "enforce",
    };
    const ports = makeFakePorts(db, repoRoot, envVars, { buildCalls, planPrompts, appliedNodes });

    const startCmd = parsePipelineArgs([
      "start",
      "--goal",
      "Ship multi-module frontier feature",
      "--issue",
      "9001",
      "--pipeline",
      "frontier",
      "--labels",
      "frontier",
      "--test-cmd",
      "echo ok",
      "--agents",
      "2",
      "--self-heal",
      "0",
      "--headless",
      "--no-github",
    ]);
    expect(startCmd.ok).toBe(true);
    if (!startCmd.ok) return;

    const res = await runPipelineCommand(startCmd.value, ports, (line) => logs.push(line));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.exitCode).toBe(0);
    expect(planPrompts[0]).toContain("Always guard nullable ports before calling them");
    expect(buildCalls.length).toBe(2);
    expect(buildCalls[0]?.fastTestCmd).toBe("bun test src/a.test.ts");
    expect(appliedNodes.length).toBe(2);
    expect(logs.some((l) => l.includes("Frontier DAG build: 2 tasks across 1 waves"))).toBe(true);

    const failPorts = makeFakePorts(db, repoRoot, envVars, {
      buildCalls: [],
      planPrompts: [],
      appliedNodes: [],
      failBuild: true,
    });
    const failCmd = parsePipelineArgs([
      "start",
      "--goal",
      "Failing frontier build",
      "--issue",
      "9002",
      "--pipeline",
      "frontier",
      "--labels",
      "frontier",
      "--test-cmd",
      "echo ok",
      "--self-heal",
      "0",
      "--headless",
      "--no-github",
    ]);
    expect(failCmd.ok).toBe(true);
    if (!failCmd.ok) return;

    const failRes = await runPipelineCommand(failCmd.value, failPorts, () => {});
    expect(failRes.ok).toBe(true);
    if (failRes.ok) expect(failRes.value.exitCode).toBe(1);
    const lessonsAfter = await memStore.listLessons();
    expect(lessonsAfter.length).toBe(2);
    expect(lessonsAfter.some((l) => l.symptom.includes("compile error in module"))).toBe(true);
  });
});
