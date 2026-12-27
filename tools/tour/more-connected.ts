/** Commands that need GitHub or tmux, on a computer that has them. */
import type { Stop } from "./stop";

export const MORE_GITHUB: readonly Stop[] = [
  { argv: "breaker status", says: /breaker: closed/ },
  { argv: ["intake", "check", "--title", "Add sub"], says: /0 of 25 open auto-patrol issues/ },
  { argv: "decompose analyze 99", code: 1, says: /Could not fetch issue #99/ },
  { argv: "decompose advance", says: /No split issue is open/ },
  { argv: "decompose afford 1", says: /Issue #1 is not a piece/ },
  { argv: "decompose split 1", code: 1, says: /Nobody allowed a split of #1/ },
  { argv: "predict risk --issue 1", says: /"level":"low"/ },
  { argv: "pr status", says: /#3 .*feat: subtract .*PENDING +SUCCESS/ },
  { argv: "pr review 3", code: 1, says: /No review of PR #3: / },
  { argv: "pr review 9", code: 1, says: /Failed to fetch PR #9: PR #9 not found/ },
  { argv: "pr merge 3", code: 1, says: /Auto-merge is disabled/ },
  { argv: "pr cleanup", says: /No stale PRs/ },
  { argv: "pr patrol", says: /patrol complete/ },
  { argv: "review-rerun check 3", says: /No rerun requested/ },
  { argv: "review-rerun request 3 abc1234 claude", says: /Rerun requested for PR #3/ },
  { argv: "auth login", says: /Logged in as/ },
  { argv: "auth users", says: /^\* / },
  { argv: "scorecard", says: /Agent PRs closed +0/ },
];

const TERMINAL: readonly Omit<Stop, "needs">[] = [
  { argv: ["session", "--goal", "Fix the login", "--dry-run"], says: /- "reproducer": / },
  { argv: ["session", "tour", "-t", "feature-dev"], says: /Claude is starting in .*claude-tour/ },
  { argv: "session tour", code: 1, says: /already exists/ },
  { argv: "session other --no-launch", says: /Start Claude in it yourself/ },
  { argv: "ps", says: /claude-tour[\s\S]*1 running/ },
  { argv: "status", says: /claude-tour/ },
  { argv: "logs tour", says: /Captured 2 pane/ },
  { argv: "session late --no-launch", says: /claude-late/ },
  { argv: "cleanup", says: /claude-late/ },
  { argv: "cleanup --force", says: /claude-late/ },
  { argv: "fleet init", says: /Generated fleet config/ },
  { argv: "fleet start", code: 1, says: /daemon of calc ended at once/ },
  { argv: "fleet status", says: /fleet/i },
  { argv: "daemon start --detach --no-github", says: /detached tmux session/ },
  { argv: "daemon stop", says: /Daemon stopped|cleaned up/ },
];
export const MORE_TERMINAL: readonly Stop[] = TERMINAL.map((stop) => ({ ...stop, needs: "tmux" }));
