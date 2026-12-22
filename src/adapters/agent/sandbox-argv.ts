import type { Result } from "../../shared/kernel/result";
import { buildMicroVmArgv, type MicroVmBackend } from "./microvm-sandbox";
import { buildSandboxArgv, type SandboxConfig, type WorkspaceMount } from "./sandbox-policy";

function isMicroVmBackend(b: SandboxConfig["backend"]): b is MicroVmBackend {
  return b === "gvisor" || b === "kata" || b === "firecracker";
}

function mbFor(u: string, n: number) {
  if (u === "g") return n * 1024;
  if (u === "k") return Math.ceil(n / 1024);
  return n;
}

function parseMemoryMb(raw: string | undefined): number {
  if (!raw) return 2048;
  const m = /^(\d+)([kmg])?$/i.exec(raw.trim());
  if (!m) return 2048;
  const n = Number(m[1]);
  const u = (m[2] ?? "m").toLowerCase();
  const mb = mbFor(u, n);
  return Math.max(256, Math.min(65536, mb));
}

export function buildExecutionArgv(
  cfg: SandboxConfig,
  innerArgv: readonly string[],
  env: Record<string, string>,
  parentEnv: Readonly<Record<string, string | undefined>>,
  workspace?: WorkspaceMount,
): Result<string[], string> {
  if (!isMicroVmBackend(cfg.backend)) {
    return buildSandboxArgv(cfg, innerArgv, env, workspace);
  }
  return buildMicroVmArgv(
    {
      backend: cfg.backend,
      image: cfg.image ?? "",
      uid: cfg.uid,
      gid: cfg.gid,
      vcpus: 2,
      memoryMb: parseMemoryMb(cfg.memoryLimit),
      pidsLimit: cfg.pidsLimit ?? 256,
      readOnlyRoot: true,
      network: "none",
      workspaceCwd: workspace?.cwd ?? "/tmp",
      readOnlyWorkspace: workspace?.readOnly ?? cfg.readOnlyWorkspace,
      ...(cfg.runtimeBin ? { runtimeBin: cfg.runtimeBin } : {}),
    },
    innerArgv,
    parentEnv,
  );
}
