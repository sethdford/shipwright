/**
 * The `srt` sandbox backend (ADR-0006 amendment): runs the whole Claude CLI process under Anthropic's
 * sandbox runtime (https://github.com/anthropic-experimental/sandbox-runtime). It is the one backend a
 * live agent can use, because its proxy lets the model API through and nothing else. The others cut the
 * network off, and with it the model.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_SANDBOX } from "./agent-permissions";
import type { AgentEnv } from "./agent-sdk-runner";

export interface SrtSettings {
  readonly network: {
    readonly allowedDomains: readonly string[];
    readonly deniedDomains: readonly string[];
  };
  readonly filesystem: {
    readonly denyRead: readonly string[];
    readonly allowWrite: readonly string[];
    readonly denyWrite: readonly string[];
  };
  /** Linux: lets Claude's own Bash sandbox, which has no network at all, start inside this one. */
  readonly allowNestedUserNamespaces: true;
}

const hostOf = (url: string | undefined): string | null => {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
};

/** The hosts Claude needs to answer: the model API, or the provider the environment selects. */
export function modelApiDomains(env: AgentEnv): string[] {
  const base = hostOf(env.ANTHROPIC_BASE_URL);
  if (base) return [base];
  if (env.CLAUDE_CODE_USE_BEDROCK === "1") {
    const region = /^[a-z0-9-]+$/.test(env.AWS_REGION ?? "") ? env.AWS_REGION : "us-east-1";
    return [`bedrock-runtime.${region}.amazonaws.com`, `sts.${region}.amazonaws.com`];
  }
  if (env.CLAUDE_CODE_USE_VERTEX === "1") return ["*.googleapis.com"];
  // The last two renew a subscription sign-in.
  return ["api.anthropic.com", "platform.claude.com", "claude.ai"];
}

/** Writes go to the workspace, the scratch folder and Claude's own state; its settings stay fixed. */
export function buildSrtSettings(
  env: AgentEnv,
  scratch: string,
  workspace: string | undefined,
): SrtSettings {
  const config = env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? "~", ".claude");
  return {
    network: { allowedDomains: modelApiDomains(env), deniedDomains: [] },
    filesystem: {
      denyRead: [...(AGENT_SANDBOX.filesystem?.denyRead ?? [])],
      allowWrite: [
        ...(workspace ? [workspace] : []),
        scratch,
        config,
        env.CLAUDE_CONFIG_DIR ? join(config, ".claude.json") : `${config}.json`,
      ],
      denyWrite: [join(config, "settings.json"), join(config, "settings.local.json")],
    },
    allowNestedUserNamespaces: true,
  };
}

export interface SandboxedCommand {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: string;
  dispose(): void;
}

/**
 * Wraps `argv` in `srt`. The settings go in on stdin, so no file holds them that the agent could reach.
 * `srt` reads them to the end before it starts the command, and refuses to run when they don't parse.
 */
export function wrapInSrt(
  argv: readonly string[],
  env: AgentEnv,
  workspace: string | undefined,
): SandboxedCommand {
  const scratch = mkdtempSync(join(tmpdir(), "sw-srt-"));
  return {
    argv: ["srt", "--settings", "/dev/stdin", "--", ...argv],
    env: { ...env, TMPDIR: scratch, CLAUDE_TMPDIR: scratch, CLAUDE_CODE_TMPDIR: scratch },
    stdin: JSON.stringify(buildSrtSettings(env, scratch, workspace)),
    dispose: () => rmSync(scratch, { recursive: true, force: true }),
  };
}
