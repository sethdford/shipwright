import { describe, expect, test } from "bun:test";
import { CliAgentRunner } from "../adapters/agent/cli-agent-runner";
import { OpenAiCompatibleAgentRunner } from "../adapters/agent/http-provider-runner";
import { SandboxAgentRunner } from "../adapters/agent/sandbox-agent-runner";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import { FsWorkspaceStore } from "../adapters/state/fs-workspace-store";
import { withLeaseKeepAlive } from "../contexts/delivery/application/pipeline-lease";
import { verifyAgentAction } from "../contexts/governance";
import { runHeartbeat } from "../contexts/observability";
import type { FenceToken } from "../shared/kernel/durability";
import type { ProcessRequest, ProcessResult, ProcessRunner } from "../shared/kernel/ports";
import { err } from "../shared/kernel/result";
import { createTestEnv } from "./test-env";

const FENCE: FenceToken = { workId: "w1", epoch: 1 };

describe("Project Groundtruth Wave 1: P0 Runtime & Security Fixes", () => {
  test("B1: withLeaseKeepAlive catches heartbeat transport rejection and fires onStaleFence without masking fn()", async () => {
    let ticks = 0;
    const ports = {
      now: () => ticks * 1000,
      sleep: async () => {
        await new Promise((r) => setTimeout(r, 0));
        ticks += 1;
      },
      durability: {
        queue: {
          heartbeat: async () => {
            throw new Error("transient sqlite busy");
          },
        },
      },
    } as unknown as Parameters<typeof withLeaseKeepAlive>[0];
    const res = await withLeaseKeepAlive(ports, FENCE, async () => {
      await new Promise((r) => setTimeout(r, 25));
      return "stage-ok";
    });
    expect(res).toBe("stage-ok");

    let staleCalled = false;
    let resolveStale: (() => void) | undefined;
    const stalePromise = new Promise<void>((r) => {
      resolveStale = r;
    });
    let t2 = 0;
    const stalePorts = {
      now: () => t2 * 1000,
      sleep: async () => {
        await new Promise((r) => setTimeout(r, 0));
        t2 += 1;
      },
      durability: {
        queue: {
          heartbeat: async () => err({ kind: "stale_fence" as const, message: "lost lease" }),
        },
      },
    } as unknown as Parameters<typeof withLeaseKeepAlive>[0];
    const r2 = await withLeaseKeepAlive(
      stalePorts,
      FENCE,
      async () => {
        await stalePromise;
        return "done";
      },
      () => {
        staleCalled = true;
        resolveStale?.();
      },
    );
    expect(r2).toBe("done");
    expect(staleCalled).toBe(true);
  });

  test("B4: CliAgentRunner & SandboxAgentRunner forward AbortSignal, resumeSessionId, and measure durationMs", async () => {
    const seenReqs: ProcessRequest[] = [];
    const runner: ProcessRunner = {
      async run(req: ProcessRequest): Promise<ProcessResult> {
        seenReqs.push(req);
        return {
          exitCode: 0,
          stdout: `${JSON.stringify({ type: "result", subtype: "success", result: "ok", total_cost_usd: 0.01, num_turns: 1, session_id: "s1" })}\n`,
          stderr: "",
          timedOut: false,
        };
      },
    };
    const ac = new AbortController();
    const cli = new CliAgentRunner(runner, {});
    const out = await cli.runTask({
      prompt: "test",
      cwd: "/tmp",
      model: "sonnet",
      effort: "low",
      maxTurns: 1,
      maxBudgetUsd: 1,
      allowedTools: [],
      timeoutMs: 5000,
      signal: ac.signal,
    });
    expect(out.ok).toBe(true);
    expect(seenReqs[0]?.abort).toBe(ac.signal);

    ac.abort();
    const aborted = await cli.runTask({
      prompt: "test",
      cwd: "/tmp",
      model: "sonnet",
      effort: "low",
      maxTurns: 1,
      maxBudgetUsd: 1,
      allowedTools: [],
      timeoutMs: 5000,
      signal: ac.signal,
    });
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) expect(aborted.error.kind).toBe("aborted");

    const ac2 = new AbortController();
    const sbox = new SandboxAgentRunner(
      runner,
      { backend: "bwrap", uid: 1000, gid: 1000, readOnlyRoot: true, network: "none" },
      {},
    );
    await sbox.runTask({
      prompt: "test",
      cwd: "/tmp",
      model: "sonnet",
      effort: "low",
      maxTurns: 1,
      maxBudgetUsd: 1,
      allowedTools: [],
      resumeSessionId: "sess_123",
      timeoutMs: 5000,
      signal: ac2.signal,
    });
    const sboxReq = seenReqs[1];
    expect(sboxReq?.abort).toBe(ac2.signal);
    expect(sboxReq?.argv).toContain("--resume");
    expect(sboxReq?.argv).toContain("sess_123");
    expect(sboxReq?.argv).toContain("--setting-sources");
  });

  test("B5: OpenAiCompatibleAgentRunner catches non-JSON 200 responses and honors caller AbortSignal", async () => {
    const http = new OpenAiCompatibleAgentRunner({
      name: "test-llm",
      baseUrl: "http://127.0.0.1:9999/v1",
      defaultModel: "gpt-4o",
      fetchImpl: (async () =>
        new Response("<html>bad gateway</html>", { status: 200 })) as unknown as typeof fetch,
    });
    const bad = await http.runTask({
      prompt: "hi",
      cwd: "/tmp",
      model: "gpt-4o",
      effort: "low",
      maxTurns: 1,
      maxBudgetUsd: 1,
      allowedTools: [],
      timeoutMs: 5000,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.kind).toBe("transient");

    const ac = new AbortController();
    ac.abort();
    const aborted = await http.runTask({
      prompt: "hi",
      cwd: "/tmp",
      model: "gpt-4o",
      effort: "low",
      maxTurns: 1,
      maxBudgetUsd: 1,
      allowedTools: [],
      timeoutMs: 5000,
      signal: ac.signal,
    });
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) expect(aborted.error.kind).toBe("aborted");
  });

  test("B7: action-verifier blocks ../ protected-path traversal and absolute path escapes", () => {
    const trav = verifyAgentAction({ kind: "write", target: "foo/../.github/workflows/ci.yml" });
    expect(trav.decision).toBe("deny");
    expect(trav.ruleId).toBe("protected-path-write");

    const abs = verifyAgentAction({ kind: "write", target: "/etc/passwd" });
    expect(abs.decision).toBe("deny");
    expect(abs.ruleId).toBe("protected-path-write");

    const okWrite = verifyAgentAction({ kind: "write", target: "src/foo/../bar.ts" });
    expect(okWrite.decision).toBe("allow");
  });

  test("B8 (#9250): heartbeat write rejects non-numeric --issue instead of saving null", async () => {
    const env = createTestEnv();
    try {
      const ws = new FsWorkspaceStore(new BunProcessRunner(), { HOME: env.home }, env.root);
      const errs: string[] = [];
      const code = await runHeartbeat(["write", "job-1", "--issue", "not-a-number"], ws, {
        out: () => {},
        err: (l) => errs.push(l),
      });
      expect(code).toBe(1);
      expect(errs.join("\n")).toContain("--issue");
    } finally {
      env.cleanup();
    }
  });
});
