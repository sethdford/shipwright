/** Starts one try of one contestant at one task with Harbor, and reads what came of it. */
import { existsSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Trial, trialsIn } from "./trials";

export const MODEL = "claude-opus-5-5";
const EFFORT = "high";
const CLAUDE_VERSION = "2.1.358";
const PI_VERSION = "1.12.0";
/** The two that the published rules compare. */
export const CONTESTANTS = ["shipwright", "plain-claude"] as const;
/** Every contestant and its class in contestants.py. The thin ones differ by one stage each (ADR-0098). */
const CLASSES = {
  shipwright: "Shipwright",
  "plain-claude": "PlainClaude",
  "plain-pi": "PlainPi",
  "shipwright-thin": "ShipwrightThin",
  "shipwright-thin-review": "ShipwrightThinReview",
  "shipwright-thin-locked": "ShipwrightThinLocked",
  "shipwright-thin-attack": "ShipwrightThinAttack",
} as const;
export type ContestantName = keyof typeof CLASSES;

/** The contestants named in `text`, with commas or spaces between; the two of the rules for "". */
export function contestantsIn(text: string): readonly ContestantName[] {
  const names = text.split(/[\s,]+/).filter(Boolean);
  const wrong = names.find((n) => !Object.hasOwn(CLASSES, n));
  if (wrong)
    throw new Error(`no contestant is called ${wrong}: use ${Object.keys(CLASSES).join(", ")}`);
  return names.length > 0 ? [...new Set(names as ContestantName[])] : CONTESTANTS;
}

/** The same for both, and stated in docs/benchmark/public.md. The tasks allow 50 minutes and one CPU. */
const MACHINE = [
  ...["--agent-timeout-multiplier", "2"],
  ...["--override-cpus", "4", "--override-memory-mb", "12288"],
];

export interface Try {
  readonly task: string;
  readonly contestant: ContestantName;
  /** The archive from bundle.ts. */
  readonly bundle: string;
  /** The folder that holds all tries, and this one's name in it. */
  readonly jobs: string;
  readonly name: string;
  readonly extra?: readonly string[];
}

/** Harbor's own agents: another harness around the same model, with nothing of Shipwright in it. */
const PLAIN: Partial<Record<ContestantName, string>> = {
  "plain-claude": CLAUDE_VERSION,
  "plain-pi": PI_VERSION,
};

export const isPlain = (name: ContestantName): boolean => PLAIN[name] !== undefined;

function whoArgv(t: Try): readonly string[] {
  const agent = ["-a", `contestants:${CLASSES[t.contestant]}`];
  const version = PLAIN[t.contestant];
  if (version)
    return [...agent, "--ak", `reasoning_effort=${EFFORT}`, "--ak", `version=${version}`];
  return [
    ...[...agent, "--ak", `effort=${EFFORT}`, "--ak", `bundle=${resolve(t.bundle)}`],
    ...["--extra-docker-compose", join(import.meta.dir, "sandbox.compose.yaml")],
  ];
}

export function harborArgv(t: Try): readonly string[] {
  return [
    ...["harbor", "run", "-p", t.task, "-y", "-q", "-o", t.jobs, "--job-name", t.name],
    ...["-m", `anthropic/${MODEL}`],
    ...[...MACHINE, ...whoArgv(t), ...(t.extra ?? [])],
  ];
}

/**
 * Pi pays with a key of its own. The others never see that key, or Claude Code would leave its subscription for it.
 */
export function signIn(who: ContestantName, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { BENCH_PI_API_KEY: key, ...rest } = env;
  return who === "plain-pi" && key ? { ...rest, ANTHROPIC_API_KEY: key } : rest;
}

/** Null when Harbor wrote no result at all. An unfinished folder of the same name is moved aside. */
export async function runTry(t: Try): Promise<Trial | null> {
  const folder = join(t.jobs, t.name);
  if (existsSync(folder)) renameSync(folder, `${folder}.broken-${Date.now()}`);
  const env = { ...signIn(t.contestant, process.env), PYTHONPATH: import.meta.dir };
  const harbor = Bun.spawn([...harborArgv(t)], { env, stdout: "pipe", stderr: "inherit" });
  const said = await new Response(harbor.stdout).text();
  await harbor.exited;
  const trial = trialsIn(folder)[0] ?? null;
  if (!trial) console.error(`Harbor said: ${said.slice(-2000)}`);
  return trial;
}
