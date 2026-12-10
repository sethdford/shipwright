import type { CliRun, Flow, ProofConfig } from "./config";
import { type AppProfile, portArgs } from "./detect";
import { changedRoutes, routeFlows, touchedRoutes } from "./routes";

/**
 * What the proof stage will do for one change (ADR-0019): which app to start and how, which
 * flows to drive, which CLI runs to record. The repository's proof.json wins over detection,
 * field by field.
 */

export interface WebPlan {
  readonly start: readonly string[];
  readonly port: number;
  /** Fixed URL from proof.json, else null: the launcher reads it from the app's output or PORT. */
  readonly url: string | null;
  readonly readyPath: string;
  readonly readyTimeoutMs: number;
  readonly allowHosts: readonly string[];
  readonly flows: readonly Flow[];
  readonly source: "config" | "detected";
}

export interface ProofPlan {
  readonly web: WebPlan | null;
  readonly cli: readonly CliRun[];
  /** Why nothing (or less than expected) will run; shown in the PR section. */
  readonly notes: readonly string[];
  /** Problems that fail the proof whatever runs: a broken proof.json, or one this change turned off. */
  readonly problems: readonly string[];
}

export interface PlanInput {
  readonly config: ProofConfig;
  readonly profile: AppProfile;
  readonly changed: readonly string[];
  /** A free port the adapter picked. */
  readonly port: number;
  /** Why proof.json could not be used (it is then ignored and the app detected). */
  readonly configProblems?: readonly string[];
  /** Parsed `.shipwright/proof.json` at the base ref when this change edited it. */
  readonly baseConfig?: ProofConfig | undefined;
  /** Extra plan-level failures (e.g. changedFiles or baseConfig read error). */
  readonly extraProblems?: readonly string[];
}

export const CONFIG_FILE = ".shipwright/proof.json";

const DEFAULT_READY_MS = 120_000;

function mergeFlows(
  configured: readonly Flow[] | undefined,
  framework: NonNullable<AppProfile["web"]>["framework"] | "other",
  changed: readonly string[],
): readonly Flow[] {
  if (!configured?.length) return routeFlows(changedRoutes(framework, changed));
  const visited = new Set<string>();
  for (const flow of configured) {
    for (const step of flow.steps) if ("goto" in step) visited.add(step.goto);
  }
  const missing = touchedRoutes(framework, changed).filter((r) => !visited.has(r));
  return missing.length === 0 ? configured : [...configured, ...routeFlows(missing)];
}

function portFromUrl(url: string | undefined): number | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return Number(u.port || (u.protocol === "https:" ? 443 : 80));
  } catch {
    return null;
  }
}

function webPlanFor(config: ProofConfig, input: PlanInput): WebPlan | null {
  const cfg = config.web;
  const detected = input.profile.web;
  if (cfg === undefined && detected === null) return null;
  const port = cfg?.port ?? portFromUrl(cfg?.url) ?? input.port;
  const start =
    cfg?.start ??
    (detected
      ? [...detected.start, ...passThrough(detected.start, portArgs(detected.framework, port))]
      : null);
  if (start === null) return null;
  const framework = detected?.framework ?? "other";
  return {
    start,
    port,
    url: cfg?.url ?? null,
    readyPath: cfg?.readyPath ?? "/",
    readyTimeoutMs: (cfg?.readyTimeoutSec ?? 0) * 1000 || DEFAULT_READY_MS,
    allowHosts: cfg?.allowHosts ?? [],
    flows: mergeFlows(cfg?.flows, framework, input.changed),
    source: cfg?.start ? "config" : "detected",
  };
}

/** npm needs `--` before flags meant for the script (`npm run dev -- --port N`); bun, pnpm and yarn pass them on as is. */
function passThrough(start: readonly string[], args: readonly string[]): readonly string[] {
  if (args.length === 0) return [];
  return start[0] === "npm" ? ["--", ...args] : args;
}

function cliRunsFor(config: ProofConfig, profile: AppProfile): readonly CliRun[] {
  if (config.cli !== undefined) return config.cli.runs;
  const cli = profile.cli;
  if (cli === null) return [];
  return [{ name: `${cli.name} --help`, argv: [...cli.argv, "--help"], expectExit: 0 }];
}

function reductionProblems(input: PlanInput): string[] {
  const base: ProofConfig = input.baseConfig ?? { enabled: true };
  if (!base.enabled) return [];
  if (!input.config.enabled) return [`this change turned the proof off in ${CONFIG_FILE}`];
  const out: string[] = [];
  const baseCli = cliRunsFor(base, input.profile);
  const headCli = cliRunsFor(input.config, input.profile);
  if (headCli.length < baseCli.length) {
    out.push(
      `this change reduced CLI runs in ${CONFIG_FILE} (from ${baseCli.length} to ${headCli.length})`,
    );
  }
  const baseWeb = webPlanFor(base, input);
  const headWeb = webPlanFor(input.config, input);
  if (baseWeb !== null && headWeb === null) {
    out.push(`this change removed the web proof in ${CONFIG_FILE}`);
  }
  const baseFlows = base.web?.flows?.length ?? 0;
  const headFlows = input.config.web?.flows?.length ?? 0;
  if (baseFlows > 0 && headFlows < baseFlows) {
    out.push(`this change reduced web flows in ${CONFIG_FILE} (from ${baseFlows} to ${headFlows})`);
  }
  return out;
}

/**
 * The agent writes the change, so it could also write a proof.json that hides a broken app: a
 * proof.json this change made unreadable, turned off, or weakened is a failure, not a skip.
 */
function configProblems(input: PlanInput): string[] {
  const broken = (input.configProblems ?? []).map((p) => `${CONFIG_FILE}: ${p}`);
  const extra = [...(input.extraProblems ?? [])];
  const reduced = input.changed.includes(CONFIG_FILE) ? reductionProblems(input) : [];
  return [...broken, ...extra, ...reduced];
}

export function planProof(input: PlanInput): ProofPlan {
  const problems = configProblems(input);
  if (!input.config.enabled) {
    return { web: null, cli: [], notes: [`proof is turned off in ${CONFIG_FILE}`], problems };
  }
  const web = webPlanFor(input.config, input);
  const cli = cliRunsFor(input.config, input.profile);
  const notes: string[] = [];
  if (web === null && cli.length === 0) {
    notes.push(
      "no web app or CLI was detected; add .shipwright/proof.json to say how to run this app",
    );
  }
  return { web, cli, notes, problems };
}
