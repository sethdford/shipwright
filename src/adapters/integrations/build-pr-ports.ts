import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  PrConfigReader,
  PrLifecycleConfig,
  PrLifecyclePorts,
  RiskTierRules,
} from "../../contexts/integrations";
import type { Durability } from "../../shared/kernel/durability";
import { GhGithubWriter } from "../github/gh-github-writer";
import { GhPrLifecycleReader } from "../github/gh-pr-reader";
import { FsOrchestrationStore } from "../orchestration/fs-text-store";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";

function readJsonObj(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

class FsPrConfigReader implements PrConfigReader {
  constructor(
    private readonly repoDir: string,
    private readonly cwd: string,
  ) {}

  readPrLifecycleConfig(): PrLifecycleConfig {
    const cfg =
      readJsonObj(join(this.cwd, ".claude", "daemon-config.json")) ??
      readJsonObj(join(this.repoDir, ".claude", "daemon-config.json"));
    const section =
      cfg && typeof cfg.pr_lifecycle === "object" && cfg.pr_lifecycle !== null
        ? (cfg.pr_lifecycle as Record<string, unknown>)
        : {};
    const autoRaw = section.auto_merge_enabled;
    const autoMergeEnabled = autoRaw === true || autoRaw === "true";
    const staleRaw = Number.parseInt(String(section.stale_days ?? "14"), 10);
    return {
      autoMergeEnabled,
      staleDays: Number.isFinite(staleRaw) && staleRaw > 0 ? staleRaw : 14,
    };
  }

  readRiskTierRules(): RiskTierRules | null {
    const cfg =
      readJsonObj(join(this.cwd, "config", "policy.json")) ??
      readJsonObj(join(this.repoDir, "config", "policy.json"));
    if (!cfg || typeof cfg.riskTierRules !== "object" || cfg.riskTierRules === null) return null;
    const r = cfg.riskTierRules as Record<string, unknown>;
    const toList = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
    return {
      ...(toList(r.critical) ? { critical: toList(r.critical) } : {}),
      ...(toList(r.high) ? { high: toList(r.high) } : {}),
      ...(toList(r.medium) ? { medium: toList(r.medium) } : {}),
    };
  }
}

export function buildPrLifecyclePorts(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  repoDir: string,
  durability: Durability,
): PrLifecyclePorts {
  const paths = resolvePaths(env);
  const runner = new BunProcessRunner();
  const fsStore = new FsOrchestrationStore(paths.home);
  const eventsPath = env.EVENTS_FILE || join(paths.home, ".shipwright", "events.jsonl");
  return {
    durability,
    reader: new GhPrLifecycleReader(runner),
    writer: new GhGithubWriter(runner, durability.sideEffects),
    config: new FsPrConfigReader(repoDir, cwd),
    appendEventLine: (line) => {
      fsStore.appendText(eventsPath, line);
    },
    now: () => Date.now(),
  };
}
