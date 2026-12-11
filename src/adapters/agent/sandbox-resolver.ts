import type {
  AgentFailure,
  AgentRunner,
  DecideRequest,
  Decision,
  ProcessRunner,
  TaskOutcome,
  TaskSpec,
} from "../../shared/kernel/ports";
import { err, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { ZERO_USAGE } from "./agent-failure";
import { CliAgentRunner } from "./cli-agent-runner";
import { SandboxAgentRunner } from "./sandbox-agent-runner";
import { type SandboxBackend, type SandboxConfig, validateSandboxConfig } from "./sandbox-policy";

export type SandboxMode = "off" | "auto" | SandboxBackend;

export interface ParsedSandboxEnv {
  readonly mode: SandboxMode;
  readonly strict: boolean;
  readonly image?: string;
  readonly uid: number;
  readonly gid: number;
  readonly memoryLimit?: string;
  readonly pidsLimit?: number;
  readonly tmpfsSizeMb?: number;
  readonly runtimeBin?: string;
  readonly readOnlyWorkspace: boolean;
}

export interface SandboxDefaults {
  readonly mode?: SandboxMode;
  readonly image?: string;
  readonly strict?: boolean;
}

export interface SandboxRunnerOptions {
  readonly readOnlyWorkspace?: boolean;
  readonly fallback?: AgentRunner;
  readonly onFallback?: (reason: string) => void;
  readonly defaultUid?: number;
  readonly defaultGid?: number;
  readonly now?: () => number;
}

const PROBE_TIMEOUT_MS = 5_000;
const FALLBACK_NON_ROOT_ID = 1000;

function parseMode(raw: string | undefined): SandboxMode {
  const norm = raw?.trim().toLowerCase() ?? "";
  if (!norm || norm === "off" || norm === "0" || norm === "false" || norm === "no") return "off";
  if (norm === "auto" || norm === "bwrap" || norm === "docker" || norm === "podman") return norm;
  return "off";
}

function parseBool(raw: string | undefined): boolean {
  const norm = raw?.trim().toLowerCase() ?? "";
  return norm === "1" || norm === "true" || norm === "yes";
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 1 ? n : undefined;
}

function defaultHostId(fn: (() => number) | undefined, override?: number): number {
  if (override !== undefined && Number.isInteger(override) && override >= 1) return override;
  const host = fn?.();
  return typeof host === "number" && Number.isInteger(host) && host >= 1
    ? host
    : FALLBACK_NON_ROOT_ID;
}

/** Parses `SW_AGENT_SANDBOX*` switches into normalized ADR-0006 sandbox settings. */
export function parseSandboxEnv(
  env: Readonly<Record<string, string | undefined>>,
  opts: Pick<SandboxRunnerOptions, "readOnlyWorkspace" | "defaultUid" | "defaultGid"> = {},
): ParsedSandboxEnv {
  const uid =
    parsePositiveInt(env.SW_AGENT_SANDBOX_UID) ?? defaultHostId(process.getuid, opts.defaultUid);
  const gid =
    parsePositiveInt(env.SW_AGENT_SANDBOX_GID) ?? defaultHostId(process.getgid, opts.defaultGid);
  const image = env.SW_AGENT_SANDBOX_IMAGE?.trim() || undefined;
  const memoryLimit = env.SW_AGENT_SANDBOX_MEMORY?.trim() || undefined;
  const pidsLimit = parsePositiveInt(env.SW_AGENT_SANDBOX_PIDS);
  const tmpfsSizeMb = parsePositiveInt(env.SW_AGENT_SANDBOX_TMPFS_MB);
  const runtimeBin = env.SW_AGENT_SANDBOX_BIN?.trim() || undefined;
  return {
    mode: parseMode(env.SW_AGENT_SANDBOX),
    strict: parseBool(env.SW_AGENT_SANDBOX_STRICT),
    uid,
    gid,
    readOnlyWorkspace: opts.readOnlyWorkspace === true,
    ...(image ? { image } : {}),
    ...(memoryLimit ? { memoryLimit } : {}),
    ...(pidsLimit !== undefined ? { pidsLimit } : {}),
    ...(tmpfsSizeMb !== undefined ? { tmpfsSizeMb } : {}),
    ...(runtimeBin ? { runtimeBin } : {}),
  };
}

/** Applies daemon-config sandbox defaults without overriding explicit `SW_AGENT_SANDBOX*` env vars. */
export function applySandboxEnvDefaults(
  env: Readonly<Record<string, string | undefined>>,
  defaults?: SandboxDefaults,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  if (!defaults) return out;
  if (out.SW_AGENT_SANDBOX === undefined && defaults.mode) out.SW_AGENT_SANDBOX = defaults.mode;
  if (out.SW_AGENT_SANDBOX_IMAGE === undefined && defaults.image) {
    out.SW_AGENT_SANDBOX_IMAGE = defaults.image;
  }
  if (out.SW_AGENT_SANDBOX_STRICT === undefined && defaults.strict !== undefined) {
    out.SW_AGENT_SANDBOX_STRICT = defaults.strict ? "1" : "0";
  }
  return out;
}

function toSandboxConfig(parsed: ParsedSandboxEnv, backend: SandboxBackend): SandboxConfig {
  return {
    backend,
    uid: parsed.uid,
    gid: parsed.gid,
    readOnlyRoot: true,
    network: "none",
    readOnlyWorkspace: parsed.readOnlyWorkspace,
    ...(parsed.image ? { image: parsed.image } : {}),
    ...(parsed.memoryLimit ? { memoryLimit: parsed.memoryLimit } : {}),
    ...(parsed.pidsLimit !== undefined ? { pidsLimit: parsed.pidsLimit } : {}),
    ...(parsed.tmpfsSizeMb !== undefined ? { tmpfsSizeMb: parsed.tmpfsSizeMb } : {}),
    ...(parsed.runtimeBin ? { runtimeBin: parsed.runtimeBin } : {}),
  };
}

function cleanEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  return out;
}

/** Verifies that a sandbox runtime binary exists and can create an isolated execution context. */
export async function probeSandboxBackend(
  runner: ProcessRunner,
  backend: SandboxBackend,
  env: Readonly<Record<string, string | undefined>>,
  runtimeBin?: string,
): Promise<boolean> {
  const bin = runtimeBin ?? backend;
  const argv =
    backend === "bwrap"
      ? [bin, "--ro-bind", "/", "/", "--unshare-all", "--", "true"]
      : [bin, "info"];
  const res = await runOrFail(runner, { argv, env: cleanEnv(env), timeoutMs: PROBE_TIMEOUT_MS });
  return !res.timedOut && res.exitCode === 0;
}

async function resolveBackend(
  runner: ProcessRunner,
  parsed: ParsedSandboxEnv,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly config: SandboxConfig } | { readonly reason: string }> {
  const candidates: SandboxBackend[] =
    parsed.mode === "auto" ? ["bwrap", "docker", "podman"] : [parsed.mode as SandboxBackend];
  const reasons: string[] = [];
  for (const backend of candidates) {
    const cfg = toSandboxConfig(parsed, backend);
    const valid = validateSandboxConfig(cfg);
    if (!valid.ok) {
      reasons.push(`${backend}: ${valid.error}`);
      continue;
    }
    const available = await probeSandboxBackend(runner, backend, env, parsed.runtimeBin);
    if (available) return { config: valid.value };
    reasons.push(`${backend}: runtime unavailable or user namespaces blocked`);
  }
  return { reason: reasons.join("; ") || "no ADR-0006 sandbox backend available" };
}

/**
 * Lazily probes and activates `SandboxAgentRunner` for ADR-0006 isolation, with graceful fallback
 * to the host `AgentRunner` unless `SW_AGENT_SANDBOX_STRICT=1` enforces fail-closed isolation.
 */
export class AdaptiveSandboxAgentRunner implements AgentRunner {
  private resolved: Promise<AgentRunner | AgentFailure> | null = null;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly fallback: AgentRunner,
    private readonly parsed: ParsedSandboxEnv,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly onFallback?: (reason: string) => void,
    private readonly now?: () => number,
  ) {}

  private resolve(): Promise<AgentRunner | AgentFailure> {
    if (this.resolved) return this.resolved;
    this.resolved = (async () => {
      const attempt = await resolveBackend(this.runner, this.parsed, this.env);
      if ("config" in attempt) {
        return new SandboxAgentRunner(this.runner, attempt.config, this.env, this.now);
      }
      if (this.parsed.strict) {
        return {
          kind: "execution" as const,
          message: `ADR-0006 sandbox required (SW_AGENT_SANDBOX_STRICT=1) but unavailable: ${attempt.reason}`,
          usage: ZERO_USAGE,
        };
      }
      this.onFallback?.(
        `ADR-0006 sandbox unavailable (${attempt.reason}); falling back to host runner`,
      );
      return this.fallback;
    })();
    return this.resolved;
  }

  async decide<T>(req: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>> {
    const target = await this.resolve();
    if ("kind" in target) return err(target);
    return target.decide(req);
  }

  async runTask(spec: TaskSpec): Promise<Result<TaskOutcome, AgentFailure>> {
    const target = await this.resolve();
    if ("kind" in target) return err(target);
    return target.runTask(spec);
  }
}

/**
 * Selects either the host `AgentRunner` (`SW_AGENT_SANDBOX=off`, default) or
 * `AdaptiveSandboxAgentRunner` (`auto`, `bwrap`, `docker`, `podman`).
 */
export function createAgentRunner(
  runner: ProcessRunner,
  env: Readonly<Record<string, string | undefined>>,
  opts: SandboxRunnerOptions = {},
): AgentRunner {
  const fallback = opts.fallback ?? new CliAgentRunner(runner, env);
  const parsed = parseSandboxEnv(env, opts);
  if (parsed.mode === "off") return fallback;
  return new AdaptiveSandboxAgentRunner(runner, fallback, parsed, env, opts.onFallback, opts.now);
}
