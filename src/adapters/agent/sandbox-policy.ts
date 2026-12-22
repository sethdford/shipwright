/**
 * ADR-0006 container and user-namespace agent sandbox policy & argv builder (#8819).
 * Enforces non-root execution, read-only root filesystem, network isolation,
 * scrubbed allowlisted environment with isolated HOME, and argv-only execution.
 */
import { err, ok, type Result } from "../../shared/kernel/result";
import { agentEnv } from "./agent-sdk-runner";

export type SandboxBackend =
  "docker" | "podman" | "bwrap" | "gvisor" | "kata" | "firecracker" | "seccomp";

export const SANDBOX_BACKENDS: ReadonlySet<string> = new Set([
  "docker",
  "podman",
  "bwrap",
  "gvisor",
  "kata",
  "firecracker",
  "seccomp",
]);

export interface SandboxConfig {
  readonly backend: SandboxBackend;
  /** Must be a positive non-root UID (>= 1). */
  readonly uid: number;
  /** Must be a positive non-root GID (>= 1). */
  readonly gid: number;
  /** Root filesystem must always be mounted read-only. */
  readonly readOnlyRoot: true;
  /** Network namespace must be isolated ("none"). */
  readonly network: "none";
  /** Mount the task workspace read-only (for verifiers, reviewers and judges). */
  readonly readOnlyWorkspace?: boolean;
  /** Container image reference (required for docker/podman/microvm). */
  readonly image?: string;
  /** Container runtime binary override (defaults to `backend`). */
  readonly runtimeBin?: string;
  /** Agent executable inside the sandbox (defaults to `"claude"`). */
  readonly claudeBin?: string;
  /** Memory limit for container backends (defaults to `"2g"`). */
  readonly memoryLimit?: string;
  /** Maximum PID count for container backends (defaults to 256). */
  readonly pidsLimit?: number;
  /** Size in MiB for the writable `/tmp` tmpfs (defaults to 256). */
  readonly tmpfsSizeMb?: number;
}

export interface WorkspaceMount {
  readonly cwd: string;
  readonly readOnly: boolean;
}

export const ISOLATED_AGENT_HOME = "/tmp/sw-agent-home";
export const CONTAINER_WORKSPACE = "/workspace";

const IMAGE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,200}$/;
const MEM_RE = /^[1-9][0-9]{0,5}[kmgKMG]?$/;
const BIN_RE = /^[a-zA-Z0-9._/-]{1,200}$/;

const HOST_CREDENTIAL_DIRS = new Set(["XDG_CONFIG_HOME", "CLAUDE_CONFIG_DIR", "AWS_PROFILE"]);

export function validateWorkspacePath(cwd: string): Result<string, string> {
  if (!cwd.startsWith("/")) return err(`workspace path must be absolute: ${cwd}`);
  if (cwd.includes("\0") || cwd.includes("\n") || cwd.includes("\r")) {
    return err("workspace path contains control characters");
  }
  const segments = cwd.split("/");
  if (segments.includes("..")) return err(`workspace path may not traverse parent: ${cwd}`);
  if (cwd === "/") return err("refusing to mount filesystem root as workspace");
  return ok(cwd);
}

/** Fail-closed validation of ADR-0006 sandbox invariants before any subprocess starts. */
export function validateSandboxConfig(cfg: SandboxConfig): Result<SandboxConfig, string> {
  if (!SANDBOX_BACKENDS.has(cfg.backend)) {
    return err(`unsupported sandbox backend: ${String(cfg.backend)}`);
  }
  if (!Number.isInteger(cfg.uid) || cfg.uid < 1) {
    return err(`ADR-0006: sandbox must run non-root (invalid uid ${String(cfg.uid)})`);
  }
  if (!Number.isInteger(cfg.gid) || cfg.gid < 1) {
    return err(`ADR-0006: sandbox must run non-root (invalid gid ${String(cfg.gid)})`);
  }
  if (cfg.readOnlyRoot !== true) {
    return err("ADR-0006: sandbox root filesystem must be read-only");
  }
  if (cfg.network !== "none") {
    return err(`ADR-0006: sandbox network must be "none" (got ${String(cfg.network)})`);
  }
  if (cfg.backend !== "bwrap" && cfg.backend !== "seccomp") {
    if (!cfg.image || !IMAGE_RE.test(cfg.image)) {
      return err("ADR-0006: container sandbox requires a valid OCI image reference");
    }
  }
  if (cfg.memoryLimit !== undefined && !MEM_RE.test(cfg.memoryLimit)) {
    return err(`invalid memoryLimit: ${cfg.memoryLimit}`);
  }
  if (cfg.pidsLimit !== undefined && (!Number.isInteger(cfg.pidsLimit) || cfg.pidsLimit < 8)) {
    return err(`invalid pidsLimit: ${String(cfg.pidsLimit)}`);
  }
  if (cfg.claudeBin !== undefined && !BIN_RE.test(cfg.claudeBin)) {
    return err(`invalid claudeBin: ${cfg.claudeBin}`);
  }
  return ok(cfg);
}

/**
 * Builds the scrubbed environment for a sandboxed agent: passes through the F9 `agentEnv()`
 * allowlist, drops host config/profile directories, and pins `HOME` and `TMPDIR` inside `/tmp`.
 */
export function sanitizeSandboxEnv(
  parent: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const allowed = agentEnv(parent);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(allowed)) {
    if (!HOST_CREDENTIAL_DIRS.has(key)) out[key] = value;
  }
  out.HOME = ISOLATED_AGENT_HOME;
  out.TMPDIR = "/tmp";
  out.GIT_CONFIG_GLOBAL = "/dev/null";
  out.GIT_TERMINAL_PROMPT = "0";
  return out;
}

function buildContainerArgv(
  cfg: SandboxConfig,
  innerArgv: readonly string[],
  env: Readonly<Record<string, string>>,
  workspace?: WorkspaceMount,
): string[] {
  const bin = cfg.runtimeBin ?? cfg.backend;
  const tmpMb = cfg.tmpfsSizeMb ?? 256;
  const argv: string[] = [
    bin,
    "run",
    "--rm",
    "--init",
    "--user",
    `${cfg.uid}:${cfg.gid}`,
    "--read-only",
    "--network",
    "none",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--pids-limit",
    String(cfg.pidsLimit ?? 256),
    "--memory",
    cfg.memoryLimit ?? "2g",
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,size=${tmpMb}m`,
  ];
  for (const [k, v] of Object.entries(env)) argv.push("-e", `${k}=${v}`);
  if (workspace) {
    const mode = workspace.readOnly ? "ro" : "rw";
    argv.push("-v", `${workspace.cwd}:${CONTAINER_WORKSPACE}:${mode}`, "-w", CONTAINER_WORKSPACE);
  } else {
    argv.push("-w", "/tmp");
  }
  argv.push(cfg.image as string, ...innerArgv);
  return argv;
}

function buildBwrapArgv(
  cfg: SandboxConfig,
  innerArgv: readonly string[],
  env: Readonly<Record<string, string>>,
  workspace?: WorkspaceMount,
): string[] {
  const argv: string[] = [
    cfg.runtimeBin ?? "bwrap",
    "--die-with-parent",
    "--new-session",
    "--unshare-all",
    "--uid",
    String(cfg.uid),
    "--gid",
    String(cfg.gid),
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--clearenv",
  ];
  for (const [k, v] of Object.entries(env)) argv.push("--setenv", k, v);
  if (workspace) {
    const flag = workspace.readOnly ? "--ro-bind" : "--bind";
    argv.push(flag, workspace.cwd, workspace.cwd, "--chdir", workspace.cwd);
  } else {
    argv.push("--chdir", "/tmp");
  }
  argv.push("--", ...innerArgv);
  return argv;
}

function buildSeccompArgv(
  cfg: SandboxConfig,
  innerArgv: readonly string[],
  env: Readonly<Record<string, string>>,
): string[] {
  const bin = cfg.runtimeBin ?? "native/sandbox-rs/target/release/sandbox-rs";
  const envPairs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  return [bin, "--exec", "--", "env", "-i", ...envPairs, ...innerArgv];
}

/** Validates config and workspace path, then returns the full sandboxed argv array. */
export function buildSandboxArgv(
  cfg: SandboxConfig,
  innerArgv: readonly string[],
  env: Readonly<Record<string, string>>,
  workspace?: WorkspaceMount,
): Result<string[], string> {
  const valid = validateSandboxConfig(cfg);
  if (!valid.ok) return valid;
  if (innerArgv.length === 0) return err("sandbox inner argv must be non-empty");
  if (workspace) {
    const ws = validateWorkspacePath(workspace.cwd);
    if (!ws.ok) return ws;
  }
  if (cfg.backend === "seccomp") return ok(buildSeccompArgv(cfg, innerArgv, env));
  if (cfg.backend === "bwrap") return ok(buildBwrapArgv(cfg, innerArgv, env, workspace));
  return ok(buildContainerArgv(cfg, innerArgv, env, workspace));
}
