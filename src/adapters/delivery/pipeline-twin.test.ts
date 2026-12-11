import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type PipelinePorts,
  type PipelineTemplate,
  parsePipelineArgs,
  runPipelineCommand,
} from "../../contexts/delivery";
import { idempotencyKey } from "../../shared/kernel/durability";
import type { ProcessRequest, ProcessRunner } from "../../shared/kernel/ports";
import { ok } from "../../shared/kernel/result";
import { commitAll, gitIn, isolatedRunner } from "../../testing/git-fixture";
import { GithubTwin } from "../../testing/github-twin";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { createAgentRunner } from "../agent/sandbox-resolver";
import { SqliteDurability } from "../durability/sqlite";
import { GhGithubWriter } from "../github/gh-github-writer";
import { GhPipelineReader } from "./gh-pipeline-reader";
import { GitPipelineOps } from "./git-pipeline-ops";
import { FsTextArtifactStore } from "./text-artifact-store";

const NOW = Date.parse("2026-10-16T12:00:00Z");

const TEMPLATE: PipelineTemplate = {
  name: "standard",
  description: "Standard pipeline",
  defaults: { model: "sonnet", agents: 1 },
  stages: [
    { id: "intake", enabled: true, gate: "auto", config: {} },
    { id: "plan", enabled: true, gate: "auto", config: {} },
    { id: "build", enabled: true, gate: "auto", config: {} },
    { id: "test", enabled: true, gate: "auto", config: {} },
    { id: "review", enabled: true, gate: "auto", config: {} },
    { id: "pr", enabled: true, gate: "auto", config: {} },
  ],
};

let testEnv: TestEnv | undefined;

afterEach(() => {
  testEnv?.cleanup();
  testEnv = undefined;
});

async function createRepoWithBareOrigin(
  runner: ProcessRunner,
  root: string,
): Promise<{ repoDir: string; bareDir: string }> {
  const bareDir = join(root, "origin.git");
  const repoDir = join(root, "work");
  mkdirSync(bareDir, { recursive: true });
  mkdirSync(join(repoDir, "src"), { recursive: true });
  await gitIn(runner, bareDir, "init", "--bare");
  await gitIn(runner, repoDir, "init", "-b", "main");
  writeFileSync(join(repoDir, "README.md"), "hello\n");
  writeFileSync(join(repoDir, "src/app.ts"), "export const x = 1;\n");
  await commitAll(runner, repoDir, "initial");
  await gitIn(runner, repoDir, "remote", "add", "origin", bareDir);
  await gitIn(runner, repoDir, "push", "-u", "origin", "main");
  return { repoDir, bareDir };
}

function makeFakeBwrapRunner(bwrapCalls: ProcessRequest[]): ProcessRunner {
  return {
    run: async (req) => {
      bwrapCalls.push(req);
      if (req.argv.at(-1) === "true") {
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      }
      const isPlan = req.stdin?.includes("implementation plan") ?? false;
      const text = isPlan
        ? "# Plan\n### Task Checklist\n- [ ] Add guard\n### Definition of Done\n- [ ] Tests pass\n"
        : "# Review\nNo blocking issues.";
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          result: text,
          num_turns: 1,
          session_id: "sbx-pipe-1",
          total_cost_usd: 0.04,
          usage: { input_tokens: 200, output_tokens: 60 },
        }),
        stderr: "",
        timedOut: false,
      };
    },
  };
}

describe("pipeline end-to-end offline flow against GithubTwin + SqliteDurability + ADR-0006 sandbox", () => {
  test("runs intake -> plan (bwrap :ro) -> build -> test -> review (bwrap :ro) -> push + PR on twin", async () => {
    const env = createTestEnv();
    testEnv = env;
    const gitRunner = isolatedRunner(() => env);
    const { repoDir, bareDir } = await createRepoWithBareOrigin(gitRunner, env.root);
    const db = SqliteDurability.open(join(env.stateDir, "pipeline-twin.sqlite"));
    const twin = new GithubTwin({ repo: "sethdford/shipwright", now: () => NOW });
    const issue = twin.store.createIssue({
      title: "Add input validation",
      body: "Validate empty strings",
      labels: ["feature"],
    });

    const compositeRunner = twin.compositeRunner(gitRunner);
    const bwrapCalls: ProcessRequest[] = [];
    const agent = createAgentRunner(
      makeFakeBwrapRunner(bwrapCalls),
      { SW_AGENT_SANDBOX: "bwrap", PATH: "/usr/bin", GH_TOKEN: "must-be-scrubbed" },
      { readOnlyWorkspace: true, defaultUid: 1000, defaultGid: 1000 },
    );

    try {
      let tick = NOW;
      const procEnv = {
        HOME: env.home,
        PATH: "/usr/local/bin:/usr/bin:/bin",
        SHIPWRIGHT_STATE_DIR: env.stateDir,
      };
      const ports: PipelinePorts = {
        durability: db,
        agent,
        commands: {
          run: async () => ok({ passed: true, timedOut: false, tail: "1 pass" }),
        },
        git: new GitPipelineOps(gitRunner, procEnv),
        handoff: {
          prepare: async () => ok(join(env.root, "scratch")),
          exportAndApply: async (trustedRepo, _baseSha, _agentDir, msg) => {
            writeFileSync(join(trustedRepo, "src/app.ts"), "export const x = 2;\n");
            await commitAll(gitRunner, trustedRepo, msg);
            const sha = await gitIn(gitRunner, trustedRepo, "rev-parse", "HEAD");
            return ok({ applied: true, sha });
          },
          cleanup: async () => {},
        },
        githubReader: new GhPipelineReader(twin.ghRunner(), procEnv),
        githubWriter: new GhGithubWriter(compositeRunner, db.sideEffects),
        artifacts: new FsTextArtifactStore(),
        templates: {
          find: async () => ok({ path: "/templates/standard.json", template: TEMPLATE }),
          list: async () => ok([TEMPLATE]),
        },
        loopRunner: { runBuildLoop: async () => ok({ output: "LOOP_COMPLETE" }) },
        costs: { record: async () => {} },
        preflight: { check: async () => ok(undefined) },
        now: () => (tick += 1000),
        cwd: () => repoDir,
      };

      const parsed = parsePipelineArgs(["start", "--issue", String(issue.number), "--skip-gates"]);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const lines: string[] = [];
      const res = await runPipelineCommand(parsed.value, ports, (l) => lines.push(l));
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.status).toBe("complete");
      expect(res.value.exitCode).toBe(0);

      // 1. Issue fetched & labeled in-progress in GithubTwin (zero live GitHub calls).
      expect(twin.store.getIssue(issue.number)?.labels).toContain("in-progress");
      expect(lines.some((l) => l.includes("Add input validation"))).toBe(true);

      // 2. Plan & review ran inside ADR-0006 bwrap sandbox with read-only workspace mount & no GH_TOKEN.
      // Calls: 1 probe + 1 plan + 1 review = 3.
      expect(bwrapCalls).toHaveLength(3);
      for (const call of bwrapCalls.slice(1)) {
        expect(call.argv).toContain("--unshare-all");
        expect(call.argv.join(" ")).toContain(`--ro-bind ${repoDir} ${repoDir}`);
        expect(call.argv.join(" ")).not.toContain("must-be-scrubbed");
      }

      // 3. Branch was pushed to the local bare remote and PR was created in GithubTwin.
      const pulls = twin.store.listPulls("open");
      expect(pulls).toHaveLength(1);
      expect(pulls[0]?.title).toContain("Add input validation");
      expect(pulls[0]?.title).toContain(`#${issue.number}`);
      const pushedHeads = await gitIn(gitRunner, bareDir, "branch", "--list");
      expect(pushedHeads).toContain(pulls[0]?.headRef ?? "");

      // 4. Stale FenceToken is rejected fail-closed by GhGithubWriter + SqliteDurability.
      await db.queue.enqueue({
        pool: "test-stale",
        runId: "r-stale",
        dedupeKey: "s1",
        payload: {},
      });
      const lease = await db.queue.claim("test-stale", "w1", 60_000);
      expect(lease.ok && lease.value !== null).toBe(true);
      if (lease.ok && lease.value) {
        const fence = lease.value.fence;
        await db.queue.complete(fence, "succeeded");
        const staleWrite = await ports.githubWriter.createPullRequest(
          fence,
          idempotencyKey("pipeline", "r-stale", "pr", "feat/stale"),
          {
            title: "Stale PR",
            body: "Should not be created",
            base: "main",
            head: "feat/stale",
            labels: [],
            reviewers: [],
          },
        );
        expect(staleWrite.ok).toBe(false);
        expect(twin.store.listPulls("open")).toHaveLength(1);
      }
    } finally {
      db.close();
    }
  });
});
