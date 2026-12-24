import type { ModelProvider } from "../../contexts/intelligence";
import type { AgentRunner, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { BunProcessRunner } from "../process/bun-process-runner";
import { AgentSdkRunner, agentEnv } from "./agent-sdk-runner";
import { buildCliAgent, sandboxBackendOf } from "./build-cli-agent";
import { MultiModelRouterRunner } from "./multi-model-runner";
import { otherProviders, providerRunner } from "./other-providers";
import { SandboxAgentRunner } from "./sandbox-agent-runner";
import {
  SANDBOX_BACKENDS,
  type SandboxBackend,
  type SandboxConfig,
  validateSandboxConfig,
} from "./sandbox-policy";

export interface SandboxProbeResult {
  readonly backend: SandboxBackend;
  readonly runtimeVersion: string;
  readonly imageReady: boolean;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
): Result<number, string> {
  if (!raw?.trim()) return ok(fallback);
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(n) || n < 1) return err(`invalid ${name}: ${raw}`);
  return ok(n);
}

/**
 * Parses `SHIPWRIGHT_SANDBOX_*` env vars into an ADR-0006 `SandboxConfig`, returning `null`
 * when no sandbox backend is requested. Supports `docker`, `podman`, `bwrap`, `gvisor`, `kata`,
 * and `firecracker`. Fails closed on invalid config.
 */
export function resolveSandboxConfig(
  env: Readonly<Record<string, string | undefined>>,
): Result<SandboxConfig | null, string> {
  const rawBackend = (env.SHIPWRIGHT_SANDBOX_BACKEND ?? "").trim().toLowerCase();
  if (!rawBackend) return ok(null);
  if (!SANDBOX_BACKENDS.has(rawBackend)) {
    return err(`unsupported SHIPWRIGHT_SANDBOX_BACKEND: ${rawBackend}`);
  }
  const uid = parsePositiveInt(env.SHIPWRIGHT_SANDBOX_UID, 1000, "SHIPWRIGHT_SANDBOX_UID");
  if (!uid.ok) return uid;
  const gid = parsePositiveInt(env.SHIPWRIGHT_SANDBOX_GID, 1000, "SHIPWRIGHT_SANDBOX_GID");
  if (!gid.ok) return gid;
  const pids = parsePositiveInt(env.SHIPWRIGHT_SANDBOX_PIDS, 256, "SHIPWRIGHT_SANDBOX_PIDS");
  if (!pids.ok) return pids;
  const ro = env.SHIPWRIGHT_SANDBOX_RO_WORKSPACE;
  const cfg: SandboxConfig = {
    backend: rawBackend as SandboxBackend,
    uid: uid.value,
    gid: gid.value,
    readOnlyRoot: true,
    network: "none",
    ...(env.SHIPWRIGHT_SANDBOX_IMAGE ? { image: env.SHIPWRIGHT_SANDBOX_IMAGE.trim() } : {}),
    ...(env.SHIPWRIGHT_SANDBOX_MEMORY ? { memoryLimit: env.SHIPWRIGHT_SANDBOX_MEMORY.trim() } : {}),
    pidsLimit: pids.value,
    ...(ro === "1" || ro === "true" ? { readOnlyWorkspace: true } : {}),
  };
  return validateSandboxConfig(cfg);
}

function runtimeBinFor(cfg: SandboxConfig): string {
  if (cfg.runtimeBin) return cfg.runtimeBin;
  if (cfg.backend === "gvisor" || cfg.backend === "kata") return "docker";
  if (cfg.backend === "firecracker") return "firecracker-run";
  if (cfg.backend === "seccomp") return "native/sandbox-rs/target/release/sandbox-rs";
  return cfg.backend;
}

/** Preflight check verifying the container/bwrap/MicroVM/seccomp-bpf runtime is ready. */
export async function probeSandboxRuntime(
  cfg: SandboxConfig,
  runner: ProcessRunner,
): Promise<Result<SandboxProbeResult, string>> {
  const valid = validateSandboxConfig(cfg);
  if (!valid.ok) return valid;
  const bin = runtimeBinFor(cfg);
  if (cfg.backend === "seccomp") {
    const selfTest = await runner.run({ argv: [bin, "--self-test"], timeoutMs: 10_000 });
    if (selfTest.exitCode !== 0 || !selfTest.stdout.includes('"PASS":true')) {
      const selfTestError = selfTest.stderr.trim() || `exit ${selfTest.exitCode}`;
      return err(`seccomp-bpf sandbox "${bin}" self-test failed: ${selfTestError}`);
    }
    return ok({ backend: "seccomp", runtimeVersion: "sandbox-rs-seccomp-bpf", imageReady: true });
  }
  const ver = await runner.run({ argv: [bin, "--version"], timeoutMs: 5_000 });
  if (ver.exitCode !== 0) {
    const versionError = ver.stderr.trim() || `exit ${ver.exitCode}`;
    return err(`sandbox runtime "${bin}" unavailable: ${versionError}`);
  }
  if (cfg.backend === "bwrap" || cfg.backend === "firecracker") {
    return ok({ backend: cfg.backend, runtimeVersion: ver.stdout.trim(), imageReady: true });
  }
  const inspect = await runner.run({
    argv: [bin, "image", "inspect", cfg.image as string],
    timeoutMs: 5_000,
  });
  return ok({
    backend: cfg.backend,
    runtimeVersion: ver.stdout.trim(),
    imageReady: inspect.exitCode === 0,
  });
}

function wrapMultiModel(
  primary: AgentRunner,
  env: Readonly<Record<string, string | undefined>>,
): AgentRunner {
  const others = otherProviders(env);
  if (others.length === 0) return primary;
  const providers = {
    anthropic: primary,
    ...Object.fromEntries(others.map((name) => [name, providerRunner(name, env)])),
  };
  const orderRaw = env.SHIPWRIGHT_MODEL_FALLBACK_ORDER?.split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(
      (s): s is ModelProvider =>
        s === "anthropic" || s === "openai" || s === "google" || s === "local",
    );
  return new MultiModelRouterRunner(providers, orderRaw?.length ? orderRaw : undefined);
}

/**
 * Builds the production `AgentRunner`: uses `SandboxAgentRunner` (including MicroVM backends
 * `gvisor`/`kata`/`firecracker`) when `SHIPWRIGHT_SANDBOX_BACKEND` is set (`srt` wraps the Claude CLI
 * instead and is the only one that can reach the model API), otherwise `AgentSdkRunner`
 * with F9 env scrub; wraps in `MultiModelRouterRunner` when `SHIPWRIGHT_MULTI_MODEL=1`.
 */
export function buildAgentRunner(
  env: Readonly<Record<string, string | undefined>>,
  proc: ProcessRunner = new BunProcessRunner(),
): AgentRunner {
  if (sandboxBackendOf(env) === "srt") return wrapMultiModel(buildCliAgent(env, proc), env);
  const sandbox = resolveSandboxConfig(env);
  if (!sandbox.ok) throw new Error(sandbox.error);
  const primary: AgentRunner = sandbox.value
    ? new SandboxAgentRunner(proc, sandbox.value, env)
    : new AgentSdkRunner(agentEnv(env));
  return wrapMultiModel(primary, env);
}
