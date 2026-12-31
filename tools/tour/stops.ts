/** One real run, at least, of every command. `more-*.ts` hold the other things that each can do. */
import { MORE_GITHUB, MORE_TERMINAL } from "./more-connected";
import { MORE_PROOFS, MORE_VERIFIED } from "./more-proofs";
import { MORE_PROJECT, MORE_RECORDS, MORE_TEAM } from "./more-records";
import type { Setting, Stop } from "./stop";

const NO_GITHUB = /cannot verify \(failed\): gh exited 1/;

const SAFETY: readonly Stop[] = [
  { argv: "breaker status", code: 1, says: NO_GITHUB },
  { argv: "intake check --title Add", code: 1, says: NO_GITHUB },
  { argv: "scorecard", code: 1, says: NO_GITHUB },
  { argv: "pause touring", says: /paused: touring/ },
  { argv: "paused --no-github", says: /local pause flag: touring/ },
  { argv: "gates check --retry 0 --no-github", code: 1, says: /pause: local pause flag/ },
  { argv: "resume", says: /local pause flag cleared/ },
  { argv: "paused --no-github", code: 1, says: /^not paused/ },
  { argv: "gates check --retry 0 --no-github", says: /fix_loop: first dispatch/ },
  { argv: "budget status", says: /no daily cap \(\$0\.15 spent today\)/ },
  { argv: "failure classify --log samples/auth.log", code: 3, says: /^escalate: auth/ },
  { argv: "trust evaluate", says: /auto-merge=false .* no ProofReceipt supplied/s },
];

const VIEWS: readonly Stop[] = [
  { argv: "status", says: /#1 {2}success/ },
  { argv: "cost show", says: /Total spend: +\$0\.15/ },
  { argv: "dora show", says: /Change Failure Rate +50\.0 %/ },
  { argv: "ps", says: /No Claude team windows found/ },
  { argv: "logs", says: /No logs directory yet/ },
  { argv: "retro summary", says: /2 runs, quality=50%/ },
  { argv: "replay list", says: /#2 +failure/ },
  { argv: "daemon status", says: /⏸ #3 {2}waiting/ },
  {
    argv: "daemon metrics",
    says: /First-pass quality +\d+% +\(\d+\/[1-9][\s\S]*Issues processed +4/,
  },
  { argv: "pipeline status", says: /issue #2, failure/ },
  { argv: "fleet metrics", says: /TOTAL +2 +1 +1/ },
  { argv: "optimize report", says: /Outcomes analyzed: +2 \(1 succeeded, 50% pass rate\)/ },
  { argv: "vitals", code: 1, says: /no pipeline run found here/ },
  { argv: "ledger read --run-id x", says: /no entries/ },
];

const PROJECT: readonly Stop[] = [
  { argv: "eval mine", says: /Mined 0 holdout case\(s\) from 2 commits/ },
  { argv: "proof run --mode off", says: /proof: skipped/ },
  { argv: "governance list", says: /Use Bun/ },
  { argv: "governance rules", says: /No rule that this repository keeps was found/ },
  { argv: "tournament", code: 2, says: /--goal-file F --test-cmd CMD/ },
  { argv: "acceptance verify-red --manifest none.json", code: 1, says: /not proven red/ },
  { argv: ["route", "decide", "--goal", "Fix a typo"], says: /easy: typo/ },
  { argv: "bench plan --tasks samples/tasks.json --arms samples/arms.json", says: /1 run\(s\)/ },
  { argv: "env show", says: /detected recipe/ },
  { argv: "worktree list", says: /No worktrees found/ },
  { argv: "loop", code: 1, says: /Missing goal/ },
  { argv: "loop Goal --agents 2 --resume", code: 1, says: /goes on in the folder/ },
  { argv: "pipeline list", says: /autonomous/ },
  { argv: "pipeline message --issue 99 Hi", code: 1, says: /No run of issue #99 is open/ },
  { argv: "pipeline approve --issue 99", code: 1, says: /No run of issue #99 is open/ },
  { argv: "pipeline reject --issue 99 No", code: 1, says: /No run of issue #99 is open/ },
  { argv: "decompose analyze 1", code: 1, says: /Could not fetch issue #1/ },
  { argv: "memory show", says: /Memory: acme\/calc/ },
  { argv: "memory decision auth A session ends after 15 minutes", says: /Recorded decision/ },
  { argv: "memory search minutes session", says: /\[decisions\] auth: A session ends/ },
  { argv: "memory lessons save lessons", says: /Saved \d+ records? of \d+ runs?/ },
  { argv: "memory lessons load lessons", says: /Loaded 0 records of 0 runs/ },
  { argv: "memory analyze-failure missing.log", code: 1, says: /File not found: missing.log/ },
  { argv: "mutate --dry-run --file calc.ts", says: /Planned 2 mutant/ },
  { argv: "regression baseline", says: /Baseline saved/ },
  { argv: "redteam scan", says: /No changes to scan/ },
  { argv: "hygiene report", says: /Saved hygiene report/ },
  { argv: "prep --check", says: /Repository Prep Audit/ },
  { argv: "release status", says: /Current version: none/ },
  { argv: "docs check", says: /Documentation Status/ },
  { argv: "checkpoint list", says: /No checkpoints found/ },
  { argv: "review-rerun check", code: 1, says: /Usage: shipwright review-rerun check/ },
  { argv: "pr status", code: 1, says: /GitHub did not list the pull requests/ },
  { argv: "upgrade", code: 1, says: /Not a Shipwright checkout/ },
];

const MACHINE: readonly Stop[] = [
  { argv: "launchd status", says: /Daemon service is not running/ },
  { argv: "remote list", says: /No machines registered/ },
  { argv: "fix", code: 1, says: /Goal is required/ },
  { argv: "connect status", says: /disconnected/ },
  { argv: "doctor", says: /PREREQUISITES/ },
  { argv: "cleanup", says: /dry-run/ },
  { argv: "agent-card", says: /"protocolVersion": "1\.0\.0"/ },
  { argv: "mcp-server --list", says: /shipwright_capabilities_list/ },
  { argv: "auth status", says: /Not logged in/ },
  { argv: "github-app status", says: /not configured/ },
  { argv: "dashboard status", says: /not running/ },
  { argv: "dashboard feed", says: /"active_jobs":\[\{"issue":4,/ },
  { argv: "heartbeat list", says: /^\[\]$/ },
  { argv: "setup --help", says: /onboarding wizard/ },
  { argv: "init --help", says: /Shipwright Init/ },
  { argv: "db health", says: /Database not initialized/ },
  { argv: "session tour --dry-run --no-launch", code: 1, says: /Not inside a tmux session/ },
  { argv: "webhook status", says: /NOT set, so every event is refused/ },
  { argv: "a2a discover http://127.0.0.1:1 --allow-loopback", code: 1, says: /Unable to connect/ },
  { argv: "capabilities", says: /\[delivery\]/ },
];

const PLANNING: readonly Stop[] = [
  { argv: ["spec-check", "--text", "a must be at least b"], says: /Verdict/ },
  { argv: "model-route plan", says: /Cross-family reviewer/ },
  { argv: "strategic status", says: /Last run: +never/ },
  { argv: ["predict", "risk", "rewrite auth"], says: /"level":"high"/ },
];

const PROOFS: readonly Stop[] = [
  { argv: "prove", says: /PROVED — 6 proved, 0 counterexamples/, needs: "z3" },
];

const DEMOS: readonly Stop[] = [{ argv: "demo", says: /✓ \[z3\].*✓ \[v14-lean\]/s, needs: "lean" }];

/** Each group runs in a world of its own, from top to bottom. */
export const GROUPS: Readonly<Record<string, readonly Stop[]>> = {
  safety: SAFETY,
  views: VIEWS,
  project: PROJECT,
  machine: MACHINE,
  planning: PLANNING,
  proofs: PROOFS,
  demos: DEMOS,
  records: MORE_RECORDS,
  "project tools": MORE_PROJECT,
  team: MORE_TEAM,
  "more proofs": MORE_PROOFS,
  verified: MORE_VERIFIED,
  github: MORE_GITHUB,
  terminal: MORE_TERMINAL,
};

export const SETTINGS: Readonly<Record<string, Setting>> = {
  github: { github: true },
  terminal: { tmux: true },
};
