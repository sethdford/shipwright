import { err, ok, type Result } from "../../shared/kernel/result";
import { CONTAINER_WORKSPACE, sanitizeSandboxEnv, validateWorkspacePath } from "./sandbox-policy";

export type MicroVmBackend = "firecracker" | "gvisor" | "kata";

export interface MicroVmConfig {
  readonly backend: MicroVmBackend;
  readonly image: string;
  readonly uid: number;
  readonly gid: number;
  readonly vcpus: number;
  readonly memoryMb: number;
  readonly pidsLimit: number;
  readonly readOnlyRoot: true;
  readonly network: "none" | "egress-allowlist";
  readonly allowedEgressHosts?: readonly string[];
  readonly workspaceCwd: string;
  readonly readOnlyWorkspace?: boolean;
  readonly runtimeBin?: string;
}

const IMAGE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,200}$/;
const HOST_RE = /^[a-zA-Z0-9.-]{1,120}(:\d{1,5})?$/;

export function validateMicroVmConfig(cfg: MicroVmConfig): Result<MicroVmConfig, string> {
  if (cfg.backend !== "firecracker" && cfg.backend !== "gvisor" && cfg.backend !== "kata") {
    return err(`Unsupported MicroVM backend: ${String(cfg.backend)}`);
  }
  if (!IMAGE_RE.test(cfg.image)) return err(`Invalid MicroVM image/rootfs: ${cfg.image}`);
  if (!Number.isInteger(cfg.uid) || cfg.uid < 1 || !Number.isInteger(cfg.gid) || cfg.gid < 1) {
    return err("ADR-0006 MicroVM requires non-root UID/GID >= 1");
  }
  if (cfg.readOnlyRoot !== true) return err("ADR-0006 MicroVM requires read-only rootfs");
  if (!Number.isInteger(cfg.vcpus) || cfg.vcpus < 1 || cfg.vcpus > 32) {
    return err(`Invalid vcpus: ${cfg.vcpus}`);
  }
  if (!Number.isInteger(cfg.memoryMb) || cfg.memoryMb < 256 || cfg.memoryMb > 65536) {
    return err(`Invalid memoryMb: ${cfg.memoryMb}`);
  }
  if (!Number.isInteger(cfg.pidsLimit) || cfg.pidsLimit < 16) {
    return err(`Invalid pidsLimit: ${cfg.pidsLimit}`);
  }
  const ws = validateWorkspacePath(cfg.workspaceCwd);
  if (!ws.ok) return ws;
  if (cfg.network === "egress-allowlist") {
    const hosts = cfg.allowedEgressHosts ?? [];
    if (hosts.length === 0 || hosts.some((h) => !HOST_RE.test(h))) {
      return err("egress-allowlist requires one or more valid hostnames");
    }
  }
  return ok(cfg);
}

function buildFirecrackerArgv(cfg: MicroVmConfig, innerArgv: readonly string[]): string[] {
  const mode = cfg.readOnlyWorkspace ? "ro" : "rw";
  return [
    cfg.runtimeBin ?? "firecracker-run",
    "--rootfs",
    cfg.image,
    "--rootfs-readonly",
    "--vcpus",
    String(cfg.vcpus),
    "--memory-mb",
    String(cfg.memoryMb),
    "--uid",
    String(cfg.uid),
    "--gid",
    String(cfg.gid),
    "--network",
    cfg.network,
    "--workspace",
    `${cfg.workspaceCwd}:${CONTAINER_WORKSPACE}:${mode}`,
    "--",
    ...innerArgv,
  ];
}

function buildOciMicroVmArgv(
  cfg: MicroVmConfig,
  innerArgv: readonly string[],
  env: Record<string, string>,
): string[] {
  const ociRuntime = cfg.backend === "gvisor" ? "runsc" : "kata-runtime";
  const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const mount = `${cfg.workspaceCwd}:${CONTAINER_WORKSPACE}:${cfg.readOnlyWorkspace ? "ro" : "rw"}`;
  return [
    cfg.runtimeBin ?? "docker",
    "run",
    "--rm",
    `--runtime=${ociRuntime}`,
    "--read-only",
    `--network=${cfg.network === "none" ? "none" : "shipwright-egress"}`,
    `--user=${cfg.uid}:${cfg.gid}`,
    `--cpus=${cfg.vcpus}`,
    `--memory=${cfg.memoryMb}m`,
    `--pids-limit=${cfg.pidsLimit}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "-v",
    mount,
    "-w",
    CONTAINER_WORKSPACE,
    ...envArgs,
    cfg.image,
    ...innerArgv,
  ];
}

/**
 * Builds an argv-only invocation for kernel-isolated MicroVM execution:
 * - `gvisor`: `docker run --runtime=runsc`
 * - `kata`: `docker run --runtime=kata-runtime`
 * - `firecracker`: `firecracker-run` with strict read-only rootfs + vCPU/mem bounds
 */
export function buildMicroVmArgv(
  cfg: MicroVmConfig,
  innerArgv: readonly string[],
  parentEnv: Readonly<Record<string, string | undefined>>,
): Result<string[], string> {
  const checked = validateMicroVmConfig(cfg);
  if (!checked.ok) return checked;
  if (innerArgv.length === 0) return err("innerArgv must not be empty");
  const env = sanitizeSandboxEnv(parentEnv);
  if (cfg.network === "egress-allowlist" && cfg.allowedEgressHosts) {
    env.SHIPWRIGHT_EGRESS_ALLOWLIST = cfg.allowedEgressHosts.join(",");
  }
  if (cfg.backend === "firecracker") return ok(buildFirecrackerArgv(cfg, innerArgv));
  return ok(buildOciMicroVmArgv(cfg, innerArgv, env));
}
