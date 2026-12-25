import { err, ok, type Result } from "../../../shared/kernel/result";
import type { LoopEffort, LoopOptions, LoopParseResult } from "./loop-help";

export type { LoopEffort, LoopOptions, LoopParseResult };

const VALID_EFFORTS: readonly LoopEffort[] = ["low", "medium", "high", "xhigh"];

/** As many as the subtasks that one goal can be cut into. */
const MAX_AGENTS = 8;

type MutableLoopOpts = { -readonly [K in keyof LoopOptions]: LoopOptions[K] } & {
  additionalTestCmds: string[];
  /** Whether the person said it: only the parser needs to know. */
  maxIterationsExplicit: boolean;
  autoExtendExplicit: boolean;
};

/** What the pipeline's build stage tells its loop about the locked acceptance tests and the issue. */
const buildStageOpts = (env: Readonly<Record<string, string | undefined>>) => ({
  lockedTests: (env.SW_TG_LOCKED_TESTS ?? "").split("\n").filter(Boolean),
  lockFile: env.SW_LOOP_LOCK_FILE?.trim() ?? "",
  costIssue: env.SW_COST_ISSUE?.trim() ?? "",
  maxCostUsd: 0,
});

function defaultOpts(env: Readonly<Record<string, string | undefined>>): MutableLoopOpts {
  const maxIter = Number(env.SW_MAX_ITERATIONS ?? "20");
  const sleepSec = Number(env.SHIPWRIGHT_LOOP_SLEEP_BETWEEN_ITERATIONS ?? "2");
  const rawEffort = env.SW_EFFORT_LEVEL?.trim();
  const effort = VALID_EFFORTS.find((e) => e === rawEffort);
  return {
    goal: "",
    maxIterations: Number.isInteger(maxIter) && maxIter > 0 ? maxIter : 20,
    maxIterationsExplicit: false,
    testCmd: "",
    fastTestCmd: "",
    fastTestInterval: 5,
    additionalTestCmds: [],
    model: env.SW_MODEL?.trim() || "opus",
    effort,
    fallbackModel: env.SW_FALLBACK_MODEL?.trim() || "sonnet",
    agents: 1,
    roles: [],
    useWorktree: false,
    resume: false,
    sessionContinuity:
      env.LOOP_SESSION_CONTINUITY === "1" || env.LOOP_SESSION_CONTINUITY === "true",
    verbose: false,
    audit: false,
    auditAgent: false,
    dodFile: "",
    autoExtend: true,
    autoExtendExplicit: false,
    extensionSize: 5,
    maxExtensions: 3,
    circuitBreakerThreshold: 3,
    minProgressLines: 5,
    sleepBetweenIterationsMs: Number.isFinite(sleepSec) && sleepSec >= 0 ? sleepSec * 1000 : 2000,
    ...buildStageOpts(env),
  };
}

function splitFlag(arg: string): { readonly flag: string; readonly inline?: string } {
  const eq = arg.indexOf("=");
  return eq === -1 ? { flag: arg } : { flag: arg.slice(0, eq), inline: arg.slice(eq + 1) };
}

function takeValue(
  args: readonly string[],
  i: number,
  flag: string,
  inline: string | undefined,
): Result<{ readonly value: string; readonly next: number }, string> {
  if (inline !== undefined) {
    return inline.length > 0 ? ok({ value: inline, next: i }) : err(`Missing value for ${flag}`);
  }
  const value = args[i + 1];
  if (!value) return err(`Missing value for ${flag}`);
  return ok({ value, next: i + 1 });
}

function parseIntFlag(flag: string, raw: string, min: number): Result<number, string> {
  if (!/^\d+$/.test(raw)) {
    const label = min === 1 ? "a positive integer" : "a non-negative integer";
    return err(`${flag} must be ${label} (got: ${raw})`);
  }
  const n = Number(raw);
  if (n < min) {
    const label = min === 1 ? "a positive integer" : "a non-negative integer";
    return err(`${flag} must be ${label} (got: ${raw})`);
  }
  return ok(n);
}

const BOOL_HANDLERS: Readonly<Record<string, (o: MutableLoopOpts) => void>> = {
  // The loop never uses GitHub, and its gates are always on: older scripts still pass these two.
  "--local": () => {},
  "--quality-gates": () => {},
  "--worktree": (o) => {
    o.useWorktree = true;
  },
  "--resume": (o) => {
    o.resume = true;
  },
  "--session-continuity": (o) => {
    o.sessionContinuity = true;
  },
  "--no-session-continuity": (o) => {
    o.sessionContinuity = false;
  },
  "--verbose": (o) => {
    o.verbose = true;
  },
  "--audit": (o) => {
    o.audit = true;
  },
  "--audit-agent": (o) => {
    o.auditAgent = true;
  },
  "--no-auto-extend": (o) => {
    o.autoExtend = false;
    o.autoExtendExplicit = true;
  },
  "--auto-extend": (o) => {
    o.autoExtend = true;
    o.autoExtendExplicit = true;
  },
};

function applyBooleanFlag(flag: string, opts: MutableLoopOpts): boolean {
  const fn = BOOL_HANDLERS[flag];
  if (!fn) return false;
  fn(opts);
  return true;
}

const listOf = (value: string): readonly string[] =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

function applyStringFlag(flag: string, value: string, opts: MutableLoopOpts): Result<void, string> {
  switch (flag) {
    case "--repo":
      opts.repoOverride = value;
      return ok(undefined);
    case "--goal-file":
      if (opts.goal) return err("Give the goal once: as an argument or with --goal-file");
      opts.goalFile = value;
      return ok(undefined);
    case "--test-cmd":
      opts.testCmd = value;
      return ok(undefined);
    case "--fast-test-cmd":
      opts.fastTestCmd = value;
      return ok(undefined);
    case "--additional-test-cmds":
      opts.additionalTestCmds.push(value);
      return ok(undefined);
    case "--model":
      opts.model = value;
      return ok(undefined);
    case "--effort":
      if (!VALID_EFFORTS.includes(value as LoopEffort)) {
        return err(`--effort must be one of: ${VALID_EFFORTS.join(", ")} (got: ${value})`);
      }
      opts.effort = value as LoopEffort;
      return ok(undefined);
    case "--fallback-model":
      opts.fallbackModel = value;
      return ok(undefined);
    case "--roles":
      opts.roles = listOf(value);
      return ok(undefined);
    case "--definition-of-done":
      opts.dodFile = value;
      return ok(undefined);
    default:
      return err(`Unknown option: ${flag}`);
  }
}

function applyNumericFlag(
  flag: string,
  value: string,
  opts: MutableLoopOpts,
): Result<void, string> {
  const min = flag === "--max-restarts" || flag === "--max-extensions" ? 0 : 1;
  const parsed = parseIntFlag(flag, value, min);
  if (!parsed.ok) return parsed;
  if (flag === "--max-iterations") {
    opts.maxIterations = parsed.value;
    opts.maxIterationsExplicit = true;
  } else if (flag === "--fast-test-interval") opts.fastTestInterval = parsed.value;
  else if (flag === "--agents") opts.agents = parsed.value;
  else if (flag === "--max-turns") opts.maxTurns = parsed.value;
  else if (flag === "--extension-size") opts.extensionSize = parsed.value;
  else if (flag === "--max-extensions") opts.maxExtensions = parsed.value;
  else if (flag === "--max-restarts") opts.maxRestarts = parsed.value;
  return ok(undefined);
}

const STRING_FLAGS = new Set([
  "--repo",
  "--goal-file",
  "--test-cmd",
  "--fast-test-cmd",
  "--additional-test-cmds",
  "--model",
  "--effort",
  "--fallback-model",
  "--roles",
  "--definition-of-done",
  "--max-cost",
]);

const NUMERIC_FLAGS = new Set([
  "--max-iterations",
  "--fast-test-interval",
  "--agents",
  "--max-turns",
  "--extension-size",
  "--max-extensions",
  "--max-restarts",
]);

/** Applies the flag at `i`; the answer is the index of the argument after it. */
function applyFlag(
  args: readonly string[],
  i: number,
  opts: MutableLoopOpts,
): Result<number, string> {
  const { flag, inline } = splitFlag(args[i] ?? "");
  if (applyBooleanFlag(flag, opts)) return ok(i + 1);
  const numeric = NUMERIC_FLAGS.has(flag);
  if (!numeric && !STRING_FLAGS.has(flag)) return err(`Unknown option: ${flag}`);
  const taken = takeValue(args, i, flag, inline);
  if (!taken.ok) return taken;
  const apply = numeric ? applyNumericFlag : textFlagHandler(flag);
  const applied = apply(flag, taken.value.value, opts);
  return applied.ok ? ok(taken.value.next + 1) : applied;
}

const textFlagHandler = (flag: string) => (flag === "--max-cost" ? applyMaxCost : applyStringFlag);

/** `--max-cost USD`: what this loop may spend in all, such as the rest of a pipeline run's budget. */
function applyMaxCost(flag: string, value: string, opts: MutableLoopOpts): Result<void, string> {
  const usd = Number(value);
  if (value.trim() === "" || !Number.isFinite(usd) || usd <= 0) {
    return err(`${flag} must be an amount in dollars above 0 (got: ${value})`);
  }
  opts.maxCostUsd = usd;
  return ok(undefined);
}

function applyWord(args: readonly string[], i: number, opts: MutableLoopOpts) {
  if (opts.goal || opts.goalFile) return err(`Unexpected argument: ${args[i]}`);
  opts.goal = args[i] ?? "";
  return ok(i + 1);
}

function finish(opts: MutableLoopOpts): Result<LoopParseResult, string> {
  if (opts.maxIterationsExplicit && !opts.autoExtendExplicit) opts.autoExtend = false;
  opts.agents = Math.max(opts.agents, opts.roles.length);
  if (opts.agents > MAX_AGENTS) return err(`At most ${MAX_AGENTS} agents can work at once`);
  if (opts.agents > 1) opts.useWorktree = true;
  if (opts.useWorktree && opts.resume) {
    return err("--resume goes on in the folder it is run in; leave out --worktree and --agents");
  }
  if (!opts.resume && !opts.goal && !opts.goalFile) {
    return err('Missing goal. Usage: shipwright loop "<goal>" [options]');
  }
  return ok({ kind: "run", options: opts });
}

/** Pure parser for `shipwright loop` CLI arguments. */
export function parseLoopArgs(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): Result<LoopParseResult, string> {
  const opts = defaultOpts(env);
  let next = 0;
  for (const [i, raw] of args.entries()) {
    if (i < next) continue;
    if (raw === "--help" || raw === "-h") return ok({ kind: "help" });
    const apply = raw.startsWith("-") ? applyFlag : applyWord;
    const applied = apply(args, i, opts);
    if (!applied.ok) return applied;
    next = applied.value;
  }
  return finish(opts);
}

export { renderLoopHelp } from "./loop-help";
