import type { AgentRunner, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { BunProcessRunner } from "../process/bun-process-runner";
import { AgentSdkRunner, agentEnv } from "./agent-sdk-runner";
import { SandboxAgentRunner } from "./sandbox-agent-runner";
import { type SandboxBackend, type SandboxConfig, validateSandboxConfig } from "./sandbox-policy";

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
  if (!raw || !raw.trim()) return ok(fallback);
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(n) || n < 1) return err(`invalid ${name}: ${raw}`);
  return ok(n);
}

/**
 * Parses `SHIPWRIGHT_SANDBOX_*` env vars into an ADR-0006 `SandboxConfig`, returning `null`
 * when no sandbox backend is requested. Fails closed on invalid config (e.g., root UID or missing image).
 */
export function resolveSandboxConfig(
  env: Readonly<Record<string, string | undefined>>,
): Result<SandboxConfig | null, string> {
  const rawBackend = (env.SHIPWRIGHT_SANDBOX_BACKEND ?? "").trim().toLowerCase();
  if (!rawBackend) return ok(null);
  if (rawBackend !== "docker" && rawBackend !== "podman" && rawBackend !== "bwrap") {
    return err(`unsupported SHIPWRIGHT_SANDBOX_BACKEND: ${rawBackend}`);
  }

  const uid = parsePositiveInt(env.SHIPWRIGHT_SANDBOX_UID, 1000, "SHIPWRIGHT_SANDBOX_UID");
  if (!uid.ok) return uid;
  const gid = parsePositiveInt(env.SHIPWRIGHT_SANDBOX_GID, 1000, "SHIPWRIGHT_SANDBOX_GID");
  if (!gid.ok) return gid;
  const pids = parsePositiveInt(env.SHIPWRIGHT_SANDBOX_PIDS, 256, "SHIPWRIGHT_SANDBOX_PIDS");
  if (!pids.ok) return pids;

  const cfg: SandboxConfig = {
    backend: rawBackend,
    uid: uid.value,
    gid: gid.value,
    readOnlyRoot: true,
    network: "none",
    ...(env.SHIPWRIGHT_SANDBOX_IMAGE ? { image: env.SHIPWRIGHT_SANDBOX_IMAGE.trim() } : {}),
    ...(env.SHIPWRIGHT_SANDBOX_MEMORY ? { memoryLimit: env.SHIPWRIGHT_SANDBOX_MEMORY.trim() } : {}),
    pidsLimit: pids.value,
    ...(env.SHIPWRIGHT_SANDBOX_RO_WORKSPACE === "1" ||
    env.SHIPWRIGHT_SANDBOX_RO_WORKSPACE === "true"
      ? { readOnlyWorkspace: true }
      : {}),
  };
  return validateSandboxConfig(cfg);
}

/** Preflight check verifying the container/bwrap runtime and pre-warmed OCI image are ready. */
export async function probeSandboxRuntime(
  cfg: SandboxConfig,
  runner: ProcessRunner,
): Promise<Result<SandboxProbeResult, string>> {
  const valid = validateSandboxConfig(cfg);
  if (!valid.ok) return valid;
  const bin = cfg.runtimeBin ?? cfg.backend;
  const ver = await runner.run({ argv: [bin, "--version"], timeoutMs: 5_000 });
  if (ver.exitCode !== 0) {
    return err(
      `sandbox runtime "${bin}" unavailable: ${ver.stderr.trim() || `exit ${ver.exitCode}`}`,
    );
  }
  if (cfg.backend === "bwrap") {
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

/**
 * Builds the production `AgentRunner`: uses `SandboxAgentRunner` when `SHIPWRIGHT_SANDBOX_BACKEND`
 * is set (failing closed on invalid ADR-0006 config), otherwise `AgentSdkRunner` with F9 env scrub.
 */
export function buildAgentRunner(
  env: Readonly<Record<string, string | undefined>>,
  proc: ProcessRunner = new BunProcessRunner(),
): AgentRunner {
  const sandbox = resolveSandboxConfig(env);
  if (!sandbox.ok) throw new Error(sandbox.error);
  if (sandbox.value) {
    return new SandboxAgentRunner(proc, sandbox.value, env);
  }
  return new AgentSdkRunner(agentEnv(env));
}
