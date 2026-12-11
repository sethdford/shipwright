import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { idempotencyKey } from "../../shared/kernel/durability";
import type { ProcessRequest, ProcessRunner } from "../../shared/kernel/ports";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { CliAgentRunner } from "../agent/cli-agent-runner";
import { SqliteDurability } from "../durability/sqlite";
import { GhGithubWriter } from "../github/gh-github-writer";
import { FsPipelineTemplateLoader } from "./fs-template-loader";
import { FsTextArtifactStore } from "./text-artifact-store";

let testEnv: TestEnv | undefined;

afterEach(() => {
  testEnv?.cleanup();
  testEnv = undefined;
});

describe("CliAgentRunner (F9)", () => {
  test("strips GitHub tokens from child env and uses safe = flags before prompt", async () => {
    const calls: ProcessRequest[] = [];
    const runner: ProcessRunner = {
      run: async (req) => {
        calls.push(req);
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            type: "result",
            result: "done LOOP_COMPLETE",
            total_cost_usd: 0.03,
            usage: { input_tokens: 12, output_tokens: 8 },
          }),
          stderr: "",
          timedOut: false,
        };
      },
    };
    const agent = new CliAgentRunner(runner, {
      PATH: "/usr/bin",
      HOME: "/tmp/h",
      GH_TOKEN: "ghp_secret",
      GITHUB_TOKEN: "gho_secret",
      ANTHROPIC_API_KEY: "sk-ant-ok",
    });

    const res = await agent.runTask({
      prompt: "Do work",
      cwd: "/tmp/repo",
      model: "opus",
      effort: "high",
      allowedTools: ["Read"],
      maxTurns: 5,
      maxBudgetUsd: 1,
      timeoutMs: 10_000,
    });
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const req = calls[0];
    expect(req?.env?.GH_TOKEN).toBeUndefined();
    expect(req?.env?.GITHUB_TOKEN).toBeUndefined();
    expect(req?.env?.ANTHROPIC_API_KEY).toBe("sk-ant-ok");
    expect(req?.argv).toContain("--permission-mode");
    expect(req?.argv).toContain("dontAsk");
    expect(req?.argv).toContain("--output-format=json");
    expect(req?.argv.slice(-2)).toEqual(["--", "Do work"]);
  });
});

describe("GhGithubWriter delivery methods with SqliteDurability (F10)", () => {
  test("enforces idempotency and rejects stale FenceToken before calling gh", async () => {
    testEnv = createTestEnv();
    const db = SqliteDurability.open(join(testEnv.stateDir, "durability.db"));
    try {
      await db.queue.enqueue({ pool: "pipeline:1", runId: "p1", dedupeKey: "p1", payload: {} });
      const first = await db.queue.claim("pipeline:1", "worker-a", 10);
      expect(first.ok && first.value !== null).toBe(true);
      if (!first.ok || !first.value) return;
      const oldFence = first.value.fence;

      let ghCalls = 0;
      const runner: ProcessRunner = {
        run: async () => {
          ghCalls++;
          return {
            exitCode: 0,
            stdout: "https://github.com/org/repo/pull/7\n",
            stderr: "",
            timedOut: false,
          };
        },
      };
      const writer = new GhGithubWriter(runner, db.sideEffects);
      const key = idempotencyKey("pipeline", "p1", "pr", "feat/x");
      const req = {
        title: "T",
        body: "B",
        base: "main",
        head: "feat/x",
        labels: [],
        reviewers: [],
      };

      const r1 = await writer.createPullRequest(oldFence, key, req);
      expect(r1.ok && r1.value.url.endsWith("/pull/7") && r1.value.action === "done").toBe(true);
      expect(ghCalls).toBe(1);

      // Idempotent retry does not invoke gh a second time.
      const r2 = await writer.createPullRequest(oldFence, key, req);
      expect(r2.ok && r2.value.url.endsWith("/pull/7") && r2.value.action === "unchanged").toBe(
        true,
      );
      expect(ghCalls).toBe(1);

      // Complete lease so oldFence becomes stale; subsequent write must be rejected without calling gh.
      await db.queue.complete(oldFence, "succeeded");
      const staleKey = idempotencyKey("pipeline", "p1", "comment", "42");
      const r3 = await writer.commentOnIssue(oldFence, staleKey, 42, "hello");
      expect(r3.ok).toBe(false);
      expect(ghCalls).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe("FsTextArtifactStore & FsPipelineTemplateLoader", () => {
  test("reads/writes plain-text artifacts and loads pipeline templates in isolated test env", async () => {
    testEnv = createTestEnv();
    const store = new FsTextArtifactStore();
    const file = join(testEnv.stateDir, "notes", "state.md");
    expect((await store.write(file, "hello")).ok).toBe(true);
    expect(await store.exists(file)).toBe(true);
    const read = await store.read(file);
    expect(read.ok && read.value === "hello").toBe(true);

    const tplDir = join(testEnv.stateDir, "templates");
    mkdirSync(tplDir, { recursive: true });
    writeFileSync(
      join(tplDir, "fast.json"),
      JSON.stringify({
        name: "fast",
        description: "Fast template",
        stages: [{ id: "intake", enabled: true, gate: "auto" }],
      }),
    );
    const loader = new FsPipelineTemplateLoader(
      { HOME: testEnv.home, SHIPWRIGHT_TEMPLATES_DIR: tplDir },
      join(testEnv.stateDir, "builtin"),
    );
    const found = await loader.find("fast", testEnv.home);
    expect(found.ok && found.value.template.name === "fast").toBe(true);
    const listed = await loader.list(testEnv.home);
    expect(listed.ok && listed.value.some((t) => t.name === "fast")).toBe(true);
  });
});
