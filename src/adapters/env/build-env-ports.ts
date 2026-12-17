import { createHash } from "node:crypto";
import { join } from "node:path";
import type { EnvPorts } from "../../contexts/platform";
import type { AgentRunner } from "../../shared/kernel/ports";
import { buildAgentRunner } from "../agent/build-agent-runner";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { FsEnvCache } from "./fs-env-cache";
import { GitEnvSource } from "./git-env-source";
import { GitScratch } from "./git-scratch";
import { JailedEnvExecutor } from "./jailed-env-executor";

/** Environment recipes and their cache (ADR-0020); setup commands run through env-exec.sh. */
export function buildEnvPorts(
  env: Readonly<Record<string, string | undefined>>,
  shipwrightRoot: string,
): EnvPorts {
  const { stateDir } = resolvePaths(env);
  const runner = new BunProcessRunner({ reapGroup: true });
  const script = join(shipwrightRoot, "scripts", "lib", "env-exec.sh");
  let cachedAgent: AgentRunner | undefined;
  return {
    source: new GitEnvSource(new BunProcessRunner()),
    cache: new FsEnvCache(runner, join(stateDir, "env-cache"), { platform: process.platform }),
    exec: new JailedEnvExecutor(runner, script, env),
    scratch: new GitScratch(new BunProcessRunner(), join(stateDir, "env-scratch")),
    agent: () => {
      cachedAgent ??= buildAgentRunner(env, runner);
      return cachedAgent;
    },
    digest: (text) => createHash("sha256").update(text).digest("hex"),
    platform: { os: process.platform, arch: process.arch },
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
  };
}
