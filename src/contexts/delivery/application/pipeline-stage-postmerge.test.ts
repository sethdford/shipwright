import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import type { PipelineDeployPort } from "../pipeline-ports";
import type { StageContext } from "./pipeline-stage-intake";
import { runDeployStage, runMonitorStage, runValidateStage } from "./pipeline-stage-postmerge";

function makeFixture(overrides?: {
  deploy?: PipelineDeployPort;
  commandExitCode?: number;
  files?: Record<string, string>;
}) {
  const files = new Map<string, string>(Object.entries(overrides?.files ?? {}));
  const journal: Array<{ type: string; data: Record<string, unknown> }> = [];
  const emitted: string[] = [];
  const state = {
    branch: "feat/test",
    prUrl: "https://github.com/org/repo/pull/42",
    issueNumber: "42",
    testCmd: "bun test",
  } as unknown as PipelineState;
  const ctx = {
    repoRoot: "/repo",
    opts: { baseBranch: "main", testCmd: "bun test" },
    fence: { workId: "w-1", epoch: 1 },
    emit: (line: string) => emitted.push(line),
    ports: {
      deploy: overrides?.deploy,
      now: () => 1_760_000_000_000,
      git: { headSha: async () => ok("abcdef1234567890") },
      commands: {
        run: async () =>
          ok({
            passed: (overrides?.commandExitCode ?? 0) === 0,
            tail: (overrides?.commandExitCode ?? 0) === 0 ? "ok" : "smoke failed",
          }),
      },
      artifacts: {
        exists: async (p: string) => files.has(p),
        read: async (p: string) => {
          const val = files.get(p);
          return val !== undefined ? ok(val) : err({ kind: "not_found", message: p });
        },
        write: async (p: string, content: string) => {
          files.set(p, content);
          return ok(undefined);
        },
      },
      durability: {
        journal: {
          append: async (
            _fence: unknown,
            entry: { type: string; data: Record<string, unknown> },
          ) => {
            journal.push(entry);
            return ok({ runId: "r-1", seq: journal.length, at: "", ...entry });
          },
        },
      },
    },
  } as unknown as StageContext;
  return { state, ctx, files, journal, emitted };
}

describe("post-merge pipeline stages (deploy, validate, monitor)", () => {
  test("deploy fails closed when unconfigured and records receipt when configured", async () => {
    const unconfigured = makeFixture();
    const denied = await runDeployStage(unconfigured.state, unconfigured.ctx);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.message).toContain("SHIPWRIGHT_DEPLOY_CMD");

    const configured = makeFixture({
      deploy: {
        deploy: async (req) =>
          ok({
            deployed: true,
            environment: req.environment,
            deploymentUrl: "https://prod.example.com",
            summary: "deployed sha abcdef",
          }),
      },
    });
    const res = await runDeployStage(configured.state, configured.ctx);
    expect(res.ok).toBe(true);
    expect(configured.files.has("/repo/.claude/pipeline-artifacts/deploy-receipt.json")).toBe(true);
    expect(configured.journal.some((j) => j.type === "pipeline.deploy")).toBe(true);
  });

  test("validate runs smoke command, falls back to git HEAD, and fails closed on non-zero exit", async () => {
    const pass = makeFixture({ commandExitCode: 0 });
    expect((await runValidateStage(pass.state, pass.ctx)).ok).toBe(true);
    expect(pass.files.get("/repo/.claude/pipeline-artifacts/validate-report.json")).toContain(
      '"passed": true',
    );

    const fail = makeFixture({ commandExitCode: 1 });
    const failed = await runValidateStage(fail.state, fail.ctx);
    expect(failed.ok).toBe(false);

    const noCmd = makeFixture();
    const emptyCmdState = { ...noCmd.state, testCmd: "" } as PipelineState;
    const emptyCmdCtx = { ...noCmd.ctx, opts: { ...noCmd.ctx.opts, testCmd: "" } } as StageContext;
    expect((await runValidateStage(emptyCmdState, emptyCmdCtx)).ok).toBe(true);
    expect(noCmd.files.get("/repo/.claude/pipeline-artifacts/validate-report.json")).toContain(
      "git-head-sanity",
    );
  });

  test("monitor passes healthy canary telemetry and fails closed on SLO breach", async () => {
    const healthy = makeFixture();
    expect((await runMonitorStage(healthy.state, healthy.ctx)).ok).toBe(true);
    expect(healthy.files.get("/repo/.claude/pipeline-artifacts/monitor-report.json")).toContain(
      '"action": "complete"',
    );
    expect(healthy.journal.some((j) => j.type === "pipeline.monitor")).toBe(true);

    const breached = makeFixture({
      files: {
        "/repo/.claude/pipeline-artifacts/canary-telemetry.json": JSON.stringify({
          stage: 10,
          errorRatePct: 8.5,
          p99LatencyMs: 900,
          sampleCount: 250,
          service: "api",
        }),
      },
    });
    const rolledBack = await runMonitorStage(breached.state, breached.ctx);
    expect(rolledBack.ok).toBe(false);
    if (!rolledBack.ok) expect(rolledBack.error.message).toContain("SLO breach");
    expect(breached.files.get("/repo/.claude/pipeline-artifacts/monitor-report.json")).toContain(
      "rollback_and_compile_invariant",
    );
  });
});
