export type LoopEffort = "low" | "medium" | "high" | "xhigh";

export interface LoopOptions {
  readonly goal: string;
  readonly goalFile?: string;
  readonly repoOverride?: string;
  readonly local: boolean;
  readonly maxIterations: number;
  readonly maxIterationsExplicit: boolean;
  readonly testCmd: string;
  readonly fastTestCmd: string;
  readonly fastTestInterval: number;
  readonly additionalTestCmds: readonly string[];
  readonly model: string;
  readonly effort?: LoopEffort;
  readonly fallbackModel: string;
  readonly agents: number;
  readonly roles: string;
  readonly useWorktree: boolean;
  readonly maxTurns?: number;
  readonly resume: boolean;
  readonly sessionContinuity: boolean;
  readonly verbose: boolean;
  readonly audit: boolean;
  readonly auditAgent: boolean;
  readonly qualityGates: boolean;
  readonly dodFile: string;
  readonly autoExtend: boolean;
  readonly autoExtendExplicit: boolean;
  readonly extensionSize: number;
  readonly maxExtensions: number;
  readonly maxRestarts: number;
  readonly circuitBreakerThreshold: number;
  readonly minProgressLines: number;
  readonly sleepBetweenIterationsMs: number;
  /** Locked acceptance tests (`SW_TG_LOCKED_TESTS`): red on the base by design. */
  readonly lockedTests: readonly string[];
  /** Their lock (`SW_LOOP_LOCK_FILE`): every iteration runs them. Empty when there is none. */
  readonly lockFile: string;
  /** The issue this loop builds, for the cost ledger; empty when a person started it. */
  readonly costIssue: string;
  /** `--max-cost`: dollars this loop may spend in all; 0 when only the daily cap applies. */
  readonly maxCostUsd: number;
}

export type LoopParseResult =
  { readonly kind: "help" } | { readonly kind: "run"; readonly options: LoopOptions };

export function renderLoopHelp(version: string): string {
  return [
    `shipwright v${version} — Continuous Loop`,
    "",
    "USAGE",
    '  shipwright loop "<goal>" [options]',
    "",
    "OPTIONS",
    "  --repo <path>             Change to directory before running (must be a git repo)",
    "  --goal-file <path>        Read the goal from a file (keeps it out of the process list)",
    "  --local                   Disable GitHub operations (local-only mode)",
    "  --max-iterations N        Max loop iterations (default: 20)",
    "  --max-cost USD            Stop once this loop has spent USD (default: daily cap only)",
    '  --test-cmd "cmd"          Test command to run between iterations',
    '  --fast-test-cmd "cmd"     Fast/subset test command (alternates with full)',
    "  --fast-test-interval N    Run full tests every N iterations (default: 5)",
    '  --additional-test-cmds "cmd" Extra test command (repeatable)',
    "  --model MODEL             Claude model to use (default: opus)",
    "  --effort low|medium|high|xhigh   Effort level for Claude reasoning",
    "  --fallback-model MODEL    Fallback model on rate limits (default: sonnet)",
    "  --agents N                Number of parallel agents (default: 1)",
    '  --roles "r1,r2,..."       Role per agent',
    "  --worktree                Use git worktrees for isolation (auto if agents > 1)",
    "  --max-turns N             Max API turns per Claude session",
    "  --resume                  Resume from existing durable state / .claude/loop-state.md",
    "  --max-restarts N          Max session restarts on exhaustion (default: 0)",
    "  --verbose                 Show full Claude output (default: summary)",
    "  --audit                   Inject self-audit checklist into agent prompt",
    "  --audit-agent             Run separate auditor agent after each iteration",
    "  --quality-gates           Enable automated quality gates before accepting completion",
    "  --definition-of-done FILE DoD checklist file",
    "  --no-auto-extend          Disable auto-extension when max iterations reached",
    "  --auto-extend             Auto-extend even with an explicit --max-iterations",
    "  --extension-size N        Additional iterations per extension (default: 5)",
    "  --max-extensions N        Max number of auto-extensions (default: 3)",
    "  --help                    Show this help",
  ].join("\n");
}
