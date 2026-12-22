import { err, ok, type Result } from "../../../shared/kernel/result";
import { parseAcceptanceMode } from "./acceptance-mode";
import { validateModelFlags } from "./pipeline-help";
import type { PipelineCommand, PipelineStartOptions, StageId } from "./pipeline-types";

export { renderPipelineHelp, validateModelFlags } from "./pipeline-help";

const VALID_STAGES = new Set<string>([
  "intake",
  "spec_generation",
  "plan",
  "design",
  "build",
  "test",
  "review",
  "spec_verification",
  "compound_quality",
  "audit",
  "proof",
  "pr",
  "steward",
  "merge",
  "deploy",
  "validate",
  "monitor",
]);

type MutableStart = { -readonly [K in keyof PipelineStartOptions]: PipelineStartOptions[K] } & {
  completedStages: string[];
  positional: string;
};

function defaultStart(env: Readonly<Record<string, string | undefined>>): MutableStart {
  const complexity = Number(env.INTELLIGENCE_COMPLEXITY ?? "5");
  const selfHeal = Number(env.BUILD_TEST_RETRIES ?? "2");
  const acceptanceMode = parseAcceptanceMode(env.SW_ACCEPTANCE);
  return {
    goal: "",
    issueNumber: "",
    pipelineName: "standard",
    testCmd: "",
    model: "",
    fallbackModel: env.SW_FALLBACK_MODEL ?? "sonnet",
    effort: env.SW_EFFORT_LEVEL || undefined,
    agents: 1,
    skipGates: false,
    headless: false,
    baseBranch: "main",
    reviewers: "",
    labels: "",
    noGithub: false,
    noGithubLabel: false,
    ciMode: false,
    ignoreBudget: false,
    dryRun: false,
    completedStages: [],
    fastTestCmd: "",
    selfHealRetries: Number.isInteger(selfHeal) && selfHeal >= 0 ? selfHeal : 2,
    worktree: false,
    worktreeName: "",
    slackWebhook: "",
    tdd: false,
    ...(acceptanceMode ? { acceptanceMode } : {}),
    complexity: Number.isFinite(complexity) ? complexity : 5,
    positional: "",
  };
}

const BOOL_SETTERS: Readonly<Record<string, (o: MutableStart) => void>> = {
  "--local": (o) => {
    o.noGithub = true;
    o.noGithubLabel = true;
  },
  "--skip-gates": (o) => {
    o.skipGates = true;
  },
  "--headless": (o) => {
    o.headless = true;
    o.skipGates = true;
  },
  "--no-github": (o) => {
    o.noGithub = true;
  },
  "--no-github-label": (o) => {
    o.noGithubLabel = true;
  },
  "--ci": (o) => {
    o.ciMode = true;
    o.skipGates = true;
  },
  "--ignore-budget": (o) => {
    o.ignoreBudget = true;
  },
  "--dry-run": (o) => {
    o.dryRun = true;
  },
  "--worktree": (o) => {
    o.worktree = true;
  },
  "--detach": (o) => {
    o.detach = true;
  },
  "-d": (o) => {
    o.detach = true;
  },
  "--foreground": (o) => {
    o.detach = false;
  },
  "-f": (o) => {
    o.detach = false;
  },
  "--tdd": (o) => {
    o.tdd = true;
    o.acceptanceMode = "enforce";
  },
  "--resume": () => {},
};

function applyBoolFlag(arg: string, o: MutableStart): boolean {
  const fn = BOOL_SETTERS[arg];
  if (!fn) return false;
  fn(o);
  return true;
}

function applyNumericValueFlag(flag: string, value: string, o: MutableStart): Result<void, string> {
  if (flag === "--agents") {
    if (!/^[1-9]\d*$/.test(value)) return err(`--agents must be numeric (got: ${value})`);
    o.agents = Number(value);
  } else if (flag === "--max-iterations") {
    if (!/^[1-9]\d*$/.test(value)) return err(`--max-iterations must be numeric (got: ${value})`);
    o.maxIterations = Number(value);
  } else if (flag === "--max-restarts") {
    if (!/^\d+$/.test(value)) return err(`--max-restarts must be numeric (got: ${value})`);
    o.maxRestarts = Number(value);
  } else if (flag === "--self-heal") {
    if (!/^\d+$/.test(value)) return err(`--self-heal must be numeric (got: ${value})`);
    o.selfHealRetries = Number(value);
  } else {
    return err(`Unknown option: ${flag}`);
  }
  return ok(undefined);
}

const STRING_SETTERS: Readonly<Record<string, (o: MutableStart, v: string) => void>> = {
  "--goal": (o, v) => {
    o.goal = v;
  },
  "--issue": (o, v) => {
    o.issueNumber = v;
  },
  "--repo": (o, v) => {
    o.repoOverride = v;
  },
  "--pipeline": (o, v) => {
    o.pipelineName = v;
  },
  "--template": (o, v) => {
    o.pipelineName = v;
  },
  "--test-cmd": (o, v) => {
    o.testCmd = v;
  },
  "--model": (o, v) => {
    o.model = v;
  },
  "--fallback-model": (o, v) => {
    o.fallbackModel = v;
  },
  "--effort": (o, v) => {
    o.effort = v;
  },
  "--base": (o, v) => {
    o.baseBranch = v;
  },
  "--reviewers": (o, v) => {
    o.reviewers = v;
  },
  "--labels": (o, v) => {
    o.labels = v;
  },
  "--fast-test-cmd": (o, v) => {
    o.fastTestCmd = v;
  },
  "--slack-webhook": (o, v) => {
    o.slackWebhook = v;
  },
};

function applyValueFlag(flag: string, value: string, o: MutableStart): Result<void, string> {
  const setter = STRING_SETTERS[flag];
  if (setter) {
    setter(o, value);
    return ok(undefined);
  }
  if (flag === "--completed-stages") {
    o.completedStages = value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return ok(undefined);
  }
  if (flag === "--acceptance") {
    if (value !== "enforce" && value !== "warn" && value !== "off") {
      return err(`--acceptance must be enforce, warn or off (got: ${value})`);
    }
    o.acceptanceMode = value;
    return ok(undefined);
  }
  return applyNumericValueFlag(flag, value, o);
}

const WORKTREE = "--worktree=";

function applyWorktree(arg: string, o: MutableStart): Result<void, string> {
  const cleaned = arg.slice(WORKTREE.length).replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleaned) return err("Invalid worktree name (alphanumeric, hyphens, underscores only)");
  o.worktree = true;
  o.worktreeName = cleaned;
  return ok(undefined);
}

/** `--flag=value`, or `--flag` with its value in the next word. */
function applyFlag(
  arg: string,
  next: string | undefined,
  o: MutableStart,
): Result<"one word" | "two words", string> {
  if (arg.startsWith(WORKTREE)) {
    const named = applyWorktree(arg, o);
    return named.ok ? ok("one word") : named;
  }
  const eq = arg.indexOf("=");
  const flag = eq === -1 ? arg : arg.slice(0, eq);
  const val = eq === -1 ? next : arg.slice(eq + 1);
  if (!val) return err(`Missing value for ${flag}`);
  const applied = applyValueFlag(flag, val, o);
  if (!applied.ok) return applied;
  return ok(eq === -1 ? "two words" : "one word");
}

function parseFlags(
  rest: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Result<MutableStart | "help", string> {
  const o = defaultStart(env);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg === "--help" || arg === "-h") return ok("help");
    if (applyBoolFlag(arg, o)) continue;
    if (arg.startsWith("-")) {
      const applied = applyFlag(arg, rest[i + 1], o);
      if (!applied.ok) return applied;
      if (applied.value === "two words") i++;
    } else {
      o.positional ||= arg;
    }
  }
  return ok(o);
}

/** Pure parser for `shipwright pipeline <subcommand> [options]`. */
export function parsePipelineArgs(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): Result<PipelineCommand, string> {
  const [sub = "help", ...rest] = args;
  if (sub === "help" || sub === "--help" || sub === "-h") return ok({ kind: "help" });
  const parsed = parseFlags(rest, env);
  if (!parsed.ok) return parsed;
  if (parsed.value === "help") return ok({ kind: "help" });
  const o = parsed.value;
  const validModels = validateModelFlags(o, env);
  if (!validModels.ok) return validModels;
  switch (sub) {
    case "list":
      return ok({ kind: "list" });
    case "show":
      return ok({ kind: "show", name: o.positional || o.pipelineName });
    case "status":
      return ok({ kind: "status" });
    case "abort":
      return ok({ kind: "abort" });
    case "approve": {
      if (!VALID_STAGES.has(o.positional)) {
        return err(`Unknown stage to approve: ${o.positional || "(missing)"}`);
      }
      return ok({ kind: "approve", stage: o.positional as StageId });
    }
    case "resume":
      return ok({ kind: "resume", options: o });
    case "start":
      return ok({ kind: "start", options: o });
    default:
      return err(`Unknown pipeline command: ${sub}`);
  }
}
