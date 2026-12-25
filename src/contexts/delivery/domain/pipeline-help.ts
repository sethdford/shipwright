import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineStartOptions } from "./pipeline-types";

const KNOWN_MODEL_ALIASES = new Set(["opus", "sonnet", "haiku"]);
const FULL_MODEL_ID_RE = /^claude-(?:opus|sonnet|haiku)-\d+-\d+(?:-\d{8})?$/;

function isAllowedModel(val: string): boolean {
  return KNOWN_MODEL_ALIASES.has(val) || FULL_MODEL_ID_RE.test(val);
}

export function validateModelFlags(
  opts: Pick<PipelineStartOptions, "model" | "fallbackModel">,
  env: Readonly<Record<string, string | undefined>>,
): Result<void, string> {
  const check = (label: string, val: string): Result<void, string> => {
    if (!val || isAllowedModel(val)) return ok(undefined);
    return err(
      `${label}='${val}' is neither an alias nor a listed model ID; use an alias or add the ID to config/models.json`,
    );
  };
  const m = check("--model", opts.model);
  if (!m.ok) return m;
  const f = check("--fallback-model", opts.fallbackModel);
  if (!f.ok) return f;
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith("SW_MODEL_") && v) {
      const r = check(k, v);
      if (!r.ok) return r;
    }
  }
  return ok(undefined);
}

const START_OPTIONS = [
  "START OPTIONS",
  '  --goal "description"    What to build (required unless --issue)',
  "  --issue <number>        Fetch goal from GitHub issue",
  "  --repo <path>           Change to directory before running",
  "  --local                 Alias for --no-github --no-github-label",
  "  --pipeline <name>       Pipeline template (default: standard)",
  '  --test-cmd "command"    Override test command',
  "  --model <model>         Override AI model (opus, sonnet, haiku)",
  "  --agents <n>            Override agent count",
  "  --parallel              Build the issue's kept subtasks (`shipwright decompose`) side by side",
  "  --skip-gates            Auto-approve all gates",
  "  --headless              Full headless mode",
  "  --base <branch>         Base branch for PR (default: main)",
  "  --no-github             Disable GitHub integration",
  "  --dry-run               Show what would happen without executing",
  "  --self-heal <n>         Build->test retry cycles on failure (default: 2)",
  "  --acceptance <mode>     Locked acceptance tests: enforce (default), warn, off",
  "  --tdd                   Same as --acceptance enforce",
  "  --worktree [=name]      Run in a checkout of its own, so that several runs can work at once",
  "  --detach                Run in the background and write to a log file",
  "  --slack-webhook <url>   Tell a Slack channel when the run starts, waits, stops or finishes",
  "  --fallback-model <m>    Use this model while the main one is busy (default: sonnet)",
];

export function renderPipelineHelp(): string {
  return [
    "shipwright pipeline — Autonomous Feature Delivery",
    "",
    "USAGE",
    "  shipwright pipeline <command> [options]",
    "",
    "COMMANDS",
    '  start   --goal "..."    Start a new pipeline',
    "  resume                  Continue from last completed stage",
    "  status                  Show pipeline progress dashboard",
    "  abort                   Stop pipeline and mark aborted",
    "  approve <stage>         Deliver durable approval signal for a gated stage",
    "  approve [stage] --issue <n>  The same for the waiting run of an issue, from any folder",
    '  reject --issue <n> "…"  Stop the waiting run of an issue, and say why',
    '  message --issue <n> "…" Tell the open run of an issue something while it works',
    "  list                    Show available pipeline templates",
    "  show    <name>          Display pipeline stages",
    "",
    ...START_OPTIONS,
  ].join("\n");
}
