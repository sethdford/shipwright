/** One real run, at least, of every command. `more-*.ts` hold the other things that each can do. */
import { MORE_GITHUB, MORE_TERMINAL } from "./more-connected";
import { MORE_PROOFS, MORE_SPECS, MORE_VERIFIED } from "./more-proofs";
import { MORE_PROJECT, MORE_RECORDS, MORE_TEAM } from "./more-records";
import type { Setting, Stop } from "./stop";

const NO_GITHUB = /cannot verify \(failed\): gh exited 1/;
const PASS = (name: string): RegExp => new RegExp(`${name}.* \\[PASS\\]`);

const SAFETY: readonly Stop[] = [
  { argv: "hello", says: /^hello world \(shipwright \d+\.\d+\.\d+\)$/ },
  { argv: "breaker status", code: 1, says: NO_GITHUB },
  { argv: "intake check --title Add", code: 1, says: NO_GITHUB },
  { argv: "scorecard", code: 1, says: NO_GITHUB },
  { argv: "steward inspect --pr 2", code: 1, says: NO_GITHUB },
  { argv: "pause touring", says: /paused: touring/ },
  { argv: "paused --no-github", says: /local pause flag: touring/ },
  { argv: "gates check --retry 0 --no-github", code: 1, says: /pause: local pause flag/ },
  { argv: "resume", says: /local pause flag cleared/ },
  { argv: "paused --no-github", code: 1, says: /^not paused/ },
  { argv: "gates check --retry 0 --no-github", says: /fix_loop: first dispatch/ },
  { argv: "budget status", says: /no daily cap \(\$0\.15 spent today\)/ },
  { argv: "failure classify --log samples/auth.log", code: 3, says: /^escalate: auth/ },
  { argv: "guard check --kind delete --target .github/workflows/ci.yml", code: 2, says: /DENY/ },
  { argv: "guard check --kind write --target calc.ts", says: /ALLOW/ },
  { argv: "exception check --files calc.ts", says: /zero_human_review/ },
  { argv: ["escalate", "assess", "--files", "9", "--lines", "400"], says: /Decision: / },
  { argv: "trust evaluate", says: /auto-merge=false .* no ProofReceipt supplied/s },
];

const VIEWS: readonly Stop[] = [
  { argv: "status", says: /#1 {2}success/ },
  { argv: "cost show", says: /Total spend: +\$0\.15/ },
  { argv: "dora show", says: /Change Failure Rate +50\.0 %/ },
  { argv: "activity stats", says: /Pipelines: 4/ },
  { argv: "ps", says: /No Claude team windows found/ },
  { argv: "logs", says: /No logs directory yet/ },
  { argv: "roi", says: /2 runs · 1 merged · \$0\.15 spend/ },
  { argv: "trace show 1", says: /pipeline\.started.*stage=merge/s },
  { argv: "trace list", says: /#3 +\S+ +waiting +stage=merge/ },
  { argv: "otel report", says: /Pipelines total: +4/ },
  { argv: "retro summary", says: /2 runs, quality=50%/ },
  { argv: "mission-control show", says: /Active: 1 .*Waiting for you: 1/ },
  { argv: "replay list", says: /#2 +failure/ },
  { argv: "feedback health", says: /Success Rate: 100%/ },
  { argv: "daemon status", says: /⏸ #3 {2}waiting/ },
  {
    argv: "daemon metrics",
    says: /First-pass quality +\d+% +\(\d+\/[1-9][\s\S]*Issues processed +4/,
  },
  { argv: "pipeline status", says: /issue #2, failure/ },
  { argv: "fleet metrics", says: /TOTAL +2 +1 +1/ },
  { argv: "optimize report", says: /Outcomes analyzed: +2 \(1 succeeded, 50% pass rate\)/ },
  { argv: "vitals", code: 1, says: /no pipeline run found here/ },
  { argv: "instrument trends", says: /No completed runs found/ },
  { argv: "evolve-harness", says: /Harness Evolution/ },
  { argv: "progress assess --history none.json", code: 1, says: /cannot read history/ },
  { argv: "ledger read --run-id x", says: /no entries/ },
];

const PROJECT: readonly Stop[] = [
  { argv: "eval mine", says: /Mined 0 holdout case\(s\) from 2 commits/ },
  { argv: "evidence types", says: /browser .*cli /s },
  { argv: "verify score --base HEAD~1", says: /predicted merge chance \d+%/ },
  { argv: "proof run --mode off", says: /proof: skipped/ },
  { argv: "governance list", says: /Use Bun/ },
  { argv: "tournament", code: 2, says: /--goal-file F --test-cmd CMD/ },
  { argv: "acceptance verify-red --manifest none.json", code: 1, says: /not proven red/ },
  { argv: "repomodel build", says: /✓ \d+ files/ },
  { argv: "repomodel search add", says: /calc\.ts:1: function add/ },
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
  { argv: "triage analyze 1", code: 1, says: /Failed to fetch issue 1/ },
  { argv: "memory show", says: /Memory: acme\/calc/ },
  { argv: "memory decision auth A session ends after 15 minutes", says: /Recorded decision/ },
  { argv: "memory search minutes session", says: /\[decisions\] auth: A session ends/ },
  { argv: "memory analyze-failure missing.log", code: 1, says: /File not found: missing.log/ },
  { argv: "context gather --stage build --goal Add", says: /Context bundle written/ },
  { argv: "mutate --dry-run --file calc.ts", says: /Planned 2 mutant/ },
  { argv: "diff-verify --base HEAD~1 -- cat README.md", says: /EQUIVALENT/ },
  { argv: "testgen gaps calc.ts", says: /- reaches/ },
  { argv: "regression baseline", says: /Baseline saved/ },
  { argv: "architecture build", says: /enforcer disabled/ },
  { argv: "redteam scan", says: /No changes to scan/ },
  { argv: "hygiene report", says: /Saved hygiene report/ },
  { argv: "prep --check", says: /Repository Prep Audit/ },
  { argv: "changelog preview", says: /Add reaches \(#1\)/ },
  { argv: "release status", says: /Current version: none/ },
  { argv: "deploy list", code: 1, says: /GitHub did not answer for acme\/calc/ },
  { argv: "github codeowners", code: 1, says: /GitHub did not answer/ },
  { argv: "docs check", says: /Documentation Status/ },
  { argv: "checkpoint list", says: /No checkpoints found/ },
  { argv: "review-rerun check", code: 1, says: /Usage: shipwright review-rerun check/ },
  { argv: "checks available", code: 1, says: /Checks API can't be used/ },
  { argv: "pr status", code: 1, says: /GitHub did not list the pull requests/ },
  { argv: "ci generate", code: 1, says: /Pipeline config not found/ },
  { argv: "immune entropy", code: 1, says: /no TypeScript files/ },
  { argv: "upgrade", code: 1, says: /Not a Shipwright checkout/ },
];

const MACHINE: readonly Stop[] = [
  { argv: "launchd status", says: /Daemon service is not running/ },
  { argv: "remote list", says: /No machines registered/ },
  { argv: "fix", code: 1, says: /Goal is required/ },
  { argv: "reaper --dry-run", says: /No Claude team panes found/ },
  { argv: "connect status", says: /disconnected/ },
  { argv: "doctor", says: /PREREQUISITES/ },
  { argv: "cleanup", says: /dry-run/ },
  { argv: "agent-card", says: /"protocolVersion": "1\.0\.0"/ },
  { argv: "mcp-server --list", says: /shipwright_capabilities_list/ },
  { argv: "auth status", says: /Not logged in/ },
  { argv: "github-app status", says: /not configured/ },
  { argv: "stream list", says: /No streams recorded/ },
  { argv: "public-dashboard list", says: /\(none\)/ },
  { argv: "dashboard status", says: /not running/ },
  { argv: "dashboard feed", says: /"active_jobs":\[\{"issue":4,/ },
  { argv: "stall-detector status", says: /0 running, 0 stalled/ },
  { argv: "heartbeat list", says: /^\[\]$/ },
  { argv: "setup --help", says: /onboarding wizard/ },
  { argv: "init --help", says: /Shipwright Init/ },
  { argv: "db health", says: /Database not initialized/ },
  { argv: "session tour --dry-run --no-launch", code: 1, says: /Not inside a tmux session/ },
  { argv: "webhook status", says: /NOT set, so every event is refused/ },
  { argv: "tracker status", says: /Provider: none/ },
  { argv: "a2a discover http://127.0.0.1:1 --allow-loopback", code: 1, says: /Unable to connect/ },
  { argv: "capabilities", says: /\[delivery\]/ },
];

const PLANNING: readonly Stop[] = [
  { argv: "spec check --file samples/spec.md", says: /YES \(consistent\)/, needs: "z3" },
  { argv: ["spec-check", "--text", "a must be at least b"], says: /Verdict/ },
  { argv: "oversight members", says: /security-reviewer/ },
  { argv: "model-route plan", says: /Cross-family reviewer/ },
  { argv: "sre status", says: /SRE ready/ },
  { argv: "lead plan --goal Add", says: /Spec DAG goal-\w+/ },
  { argv: "merge-train plan --demo", says: /2\/2 queued/ },
  { argv: "twin plan --demo --chaos-rate 0.5", says: /2 services, 5 replay steps/ },
  { argv: "twin verify --demo", says: /PASSED \(5\/5 passed.*faults=0/ },
  { argv: "twin chaos --demo --chaos-rate 0.25", says: /PASSED \(20\/20 passed.*faults=1\)/ },
  { argv: "self-play run --domain delivery --rounds 2", says: /2\/2 passed/ },
  { argv: "self-play run --domain quality --rounds 3", says: /3\/3 passed/, needs: "z3" },
  { argv: "self-play curriculum --pass-rate=90", says: /too_easy.*\(90% pass\)/ },
  { argv: "pipeline-composer create", says: /"id":"build"/ },
  { argv: "recruit roles", says: /security-auditor/ },
  { argv: "discovery status", says: /Total discoveries: 0/ },
  { argv: "pm history", says: /0 recorded outcomes/ },
  { argv: "strategic status", says: /Last run: +never/ },
  { argv: "decide status", says: /Decision Engine Status/ },
  { argv: ["predict", "risk", "rewrite auth"], says: /"level":"high"/ },
  { argv: ["intelligence", "analyze", "Add a login page"], says: /"recommended_template"/ },
  { argv: "campaign plan --file samples/campaign.json", says: /VALID \(2 waves\)/ },
];

const PROOFS: readonly Stop[] = [
  { argv: "prove", says: /PROVED — 6 proved, 0 counterexamples/, needs: "z3" },
  {
    argv: "satisfix verify --spec samples/spec.json --evidence samples/evidence.json",
    says: /COMPLETE \(2\/2 = 100%\)/,
  },
  {
    argv: "satisfix verify --spec samples/spec.json --evidence samples/half-evidence.json",
    code: 2,
    says: /unbound: REQ-002/,
  },
  { argv: "shadow mine --traces samples/traces.json", says: /1 endpoint invariant/ },
  { argv: "otel-compile --input samples/spans.json", says: /1 holdout scenario/ },
  { argv: "pcc init --out samples/pcc.json --demo", says: /Wrote PCC bundle/ },
  { argv: "pcc verify --bundle samples/pcc.json", says: /ALLOW/ },
  { argv: "canary evaluate --stage 10 --error-pct 0 --p99-ms 9 --samples 500", says: /advance/ },
  {
    argv: "canary evaluate --stage 10 --error-pct 50 --p99-ms 9 --samples 500",
    code: 2,
    says: /rollback/,
  },
  {
    argv: "boundary verify --egress-blocked true --zero-progress 0 --probes 0 --target a/b.ts --kind file_write --allow-paths a/",
    says: /ALLOW \(5\/5 layers/,
  },
  { argv: "fuzz self-test", code: 2, says: /plantedBug: 1 found[\s\S]*It crashes on "%"/ },
  { argv: "fuzz run calc.ts add --kind number --against main", says: /add: nothing found/ },
  { argv: "harness audit --demo", code: 2, says: /HIGH_TAX/ },
  { argv: "rules audit-skills --demo", says: /FRESH/ },
];

const DEMOS: readonly Stop[] = [
  { argv: "supply-chain demo", says: PASS("supply-chain"), needs: "z3" },
  { argv: "runtime demo", says: PASS("runtime"), needs: "cargo" },
  { argv: "autopilot demo", says: PASS("autopilot"), needs: "cargo" },
  { argv: "demo", says: /✓ \[z3\].*✓ \[v14-lean\]/s, needs: "lean" },
  ...["ops", "data", "iac", "migrate", "comply", "protocol", "zk"].map(solved),
  ...["contract", "mesh", "enclave", "compose", "chaos"].map(solved),
];

function solved(name: string): Stop {
  return { argv: `${name} demo`, says: PASS(name), needs: "z3" };
}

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
  specs: MORE_SPECS,
  "more proofs": MORE_PROOFS,
  verified: MORE_VERIFIED,
  github: MORE_GITHUB,
  terminal: MORE_TERMINAL,
};

export const SETTINGS: Readonly<Record<string, Setting>> = {
  github: { github: true },
  terminal: { tmux: true },
};
