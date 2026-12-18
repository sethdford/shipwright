import { describe, expect, test } from "bun:test";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { AgentSdkRunner } from "./agent-sdk-runner";
import { buildAgentRunner, probeSandboxRuntime, resolveSandboxConfig } from "./build-agent-runner";
import { MultiModelRouterRunner } from "./multi-model-runner";
import { SandboxAgentRunner } from "./sandbox-agent-runner";

describe("buildAgentRunner and sandbox preflight", () => {
  test("returns AgentSdkRunner when SHIPWRIGHT_SANDBOX_BACKEND is unset", () => {
    expect(resolveSandboxConfig({})).toEqual({ ok: true, value: null });
    expect(buildAgentRunner({})).toBeInstanceOf(AgentSdkRunner);
  });

  test("returns SandboxAgentRunner for valid Docker config and fails closed on invalid config", () => {
    const runner = buildAgentRunner(
      {
        SHIPWRIGHT_SANDBOX_BACKEND: "docker",
        SHIPWRIGHT_SANDBOX_IMAGE: "ghcr.io/sethdford/shipwright-agent:latest",
        SHIPWRIGHT_SANDBOX_UID: "1001",
        SHIPWRIGHT_SANDBOX_GID: "1001",
        SHIPWRIGHT_SANDBOX_MEMORY: "4g",
      },
      new FakeProcessRunner([]),
    );
    expect(runner).toBeInstanceOf(SandboxAgentRunner);

    expect(() =>
      buildAgentRunner({ SHIPWRIGHT_SANDBOX_BACKEND: "docker" }, new FakeProcessRunner([])),
    ).toThrow(/OCI image/);

    expect(() =>
      buildAgentRunner(
        {
          SHIPWRIGHT_SANDBOX_BACKEND: "docker",
          SHIPWRIGHT_SANDBOX_IMAGE: "alpine:latest",
          SHIPWRIGHT_SANDBOX_UID: "0",
        },
        new FakeProcessRunner([]),
      ),
    ).toThrow(/SHIPWRIGHT_SANDBOX_UID/);
  });

  test("probeSandboxRuntime checks runtime binary and OCI image availability", async () => {
    const cfg = resolveSandboxConfig({
      SHIPWRIGHT_SANDBOX_BACKEND: "docker",
      SHIPWRIGHT_SANDBOX_IMAGE: "shipwright-agent:warm",
    });
    expect(cfg.ok && cfg.value !== null).toBe(true);
    if (!cfg.ok || !cfg.value) return;

    const proc = new FakeProcessRunner([
      {
        prefix: ["docker", "--version"],
        result: { exitCode: 0, stdout: "Docker version 27.1.0\n", stderr: "" },
      },
      {
        prefix: ["docker", "image", "inspect", "shipwright-agent:warm"],
        result: { exitCode: 0, stdout: "[]\n", stderr: "" },
      },
    ]);
    const probed = await probeSandboxRuntime(cfg.value, proc);
    expect(probed).toEqual({
      ok: true,
      value: { backend: "docker", runtimeVersion: "Docker version 27.1.0", imageReady: true },
    });
  });

  test("wires gvisor MicroVM backend through SandboxAgentRunner with --runtime=runsc", async () => {
    const proc = new FakeProcessRunner([
      {
        prefix: ["docker", "run", "--rm", "--runtime=runsc"],
        result: {
          exitCode: 0,
          stdout: JSON.stringify({ type: "result", subtype: "success", result: "ok" }),
          stderr: "",
        },
      },
    ]);
    const runner = buildAgentRunner(
      {
        SHIPWRIGHT_SANDBOX_BACKEND: "gvisor",
        SHIPWRIGHT_SANDBOX_IMAGE: "shipwright-agent:warm",
        SHIPWRIGHT_SANDBOX_MEMORY: "2g",
      },
      proc,
    );
    expect(runner).toBeInstanceOf(SandboxAgentRunner);
    const out = await runner.runTask({
      prompt: "inspect",
      cwd: "/tmp/work",
      model: "sonnet",
      effort: "low",
      allowedTools: ["Read"],
      maxTurns: 2,
      maxBudgetUsd: 1,
      timeoutMs: 10_000,
    });
    expect(out.ok).toBe(true);
    expect(proc.calls[0]?.argv).toContain("--runtime=runsc");
    expect(proc.calls[0]?.argv).toContain("--read-only");
  });

  test("wraps runner in MultiModelRouterRunner when SHIPWRIGHT_MULTI_MODEL=1", () => {
    const runner = buildAgentRunner(
      {
        SHIPWRIGHT_MULTI_MODEL: "1",
        OPENAI_API_KEY: "sk-test-openai",
        GEMINI_API_KEY: "gm-test-google",
        SHIPWRIGHT_LOCAL_LLM_URL: "http://127.0.0.1:11434/v1",
      },
      new FakeProcessRunner([]),
    );
    expect(runner).toBeInstanceOf(MultiModelRouterRunner);
    const multi = runner as MultiModelRouterRunner;
    expect(multi.availableProviders()).toEqual(["anthropic", "openai", "google", "local"]);
  });
});
