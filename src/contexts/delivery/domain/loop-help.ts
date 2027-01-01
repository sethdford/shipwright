import type { LoopEffort } from "../../../shared/kernel/effort";

export type { LoopEffort };

export interface LoopOptions {
  readonly goal: string;
  readonly goalFile?: string;
  readonly repoOverride?: string;
  readonly maxIterations: number;
  readonly testCmd: string;
  readonly fastTestCmd: string;
  readonly fastTestInterval: number;
  readonly additionalTestCmds: readonly string[];
  /** The repository's own quick checks (`check:build`), run when the agent says it is done. */
  readonly checkCmd?: string;
  readonly model: string;
  readonly effort?: LoopEffort;
  readonly fallbackModel: string;
  readonly agents: number;
  /** What each agent should look after, one agent for each. */
  readonly roles: readonly string[];
  /** Work in a copy; the result lands in the folder once it is accepted. */
  readonly useWorktree: boolean;
  readonly maxTurns?: number;
  readonly resume: boolean;
  readonly sessionContinuity: boolean;
  readonly verbose: boolean;
  readonly audit: boolean;
  readonly auditAgent: boolean;
  readonly dodFile: string;
  readonly autoExtend: boolean;
  readonly extensionSize: number;
  readonly maxExtensions: number;
  readonly maxRestarts?: number;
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
    "  --local                   Accepted for older scripts: the loop itself never uses GitHub",
    "  --max-iterations N        Max loop iterations (default: 20)",
    "  --max-cost USD            Stop once this loop has spent USD (default: daily cap only)",
    '  --test-cmd "cmd"          Test command to run between iterations',
    '  --fast-test-cmd "cmd"     Fast/subset test command (alternates with full)',
    "  --fast-test-interval N    Run full tests every N iterations (default: 5)",
    '  --additional-test-cmds "cmd" Extra test command (repeatable)',
    "  --model MODEL             Claude model to use (default: opus)",
    "  --effort low|medium|high|xhigh   Effort level for Claude reasoning",
    "  --fallback-model MODEL    Use this model while the main one is busy (default: sonnet)",
    "  --agents N                Cut the goal into parts and let up to N agents build them at once",
    '  --roles "r1,r2,..."       What the parts are cut by, e.g. "api,ui,tests"; one agent for each',
    "  --worktree                Work in a copy; the result lands here once it passes (always with --agents)",
    "  --max-turns N             Max API turns per Claude session",
    "  --resume                  Resume from existing durable state / .claude/loop-state.md",
    "  --verbose                 Show full Claude output (default: summary)",
    "  --audit                   Inject self-audit checklist into agent prompt",
    "  --audit-agent             Run separate auditor agent after each iteration",
    "  --quality-gates           Accepted for older scripts: the gates are always on",
    "  --definition-of-done FILE DoD checklist file",
    "  --no-auto-extend          Disable auto-extension when max iterations reached",
    "  --auto-extend             Auto-extend even with an explicit --max-iterations",
    "  --extension-size N        Additional iterations per extension (default: 5)",
    "  --max-extensions N        Max number of auto-extensions (default: 3)",
    "  --help                    Show this help",
  ].join("\n");
}
