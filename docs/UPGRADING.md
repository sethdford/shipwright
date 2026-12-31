# Upgrading Shipwright

## 20.0 to the next release

- **72 commands are gone.** Look for them in your scripts before you upgrade: [Removed Commands](https://sethdford.github.io/shipwright/guides/removed-commands/) lists each one and what to use instead. A removed command exits with 1 and says so. What a run checks stays the same.
- **The MCP server offers 8 tools** and `shipwright demo` runs 12 checks, because the others belonged to removed commands. The Rust tools `runtime-guard-rs` and `zk-prover-rs` are gone too.
- **Claude Opus 5.6 and Sonnet 5.6.** `opus` and `sonnet` now mean the 5.6 models; `haiku` stays Haiku 5.5. Update Claude Code to 2.1.354 or later (`claude update`), because older versions don't know the new models.
- **Organizations with zero data retention:** Opus 5.6 requires [30-day data retention](https://platform.claude.com/docs/en/models/opus-5-6/migration-guide#data-retention) unless your organization is eligible to use it without. To stay on Opus 5.5, set `ANTHROPIC_DEFAULT_OPUS_MODEL=claude-opus-5-5` where Shipwright runs.
- **Cost figures are lower.** The [built-in prices](https://sethdford.github.io/shipwright/guides/cost/) were out of date and too high. If you changed them with `shipwright cost update-pricing`, your own prices stay.
- **More pull requests can merge by themselves.** One that the steward fixed is now [checked again](https://sethdford.github.io/shipwright/guides/pipeline/#when-a-merge-waits-for-you) and no longer always waits for you. To keep the old behaviour, set `recheck` to `false` in the template's steward stage.

## 15.x to 20.0

v16 to v20 add commands. They don't remove any, but most of what they add [was removed after v20](https://sethdford.github.io/shipwright/guides/removed-commands/). What needs your attention came with v18.1:

1. **The pipeline can merge by itself.** The `merge` stage merges a small, low-risk change when the proved rule allows it, and otherwise waits for you ([ADR-0047](https://github.com/sethdford/shipwright/blob/main/docs/adr/0047-merge-follows-the-proved-rule.md)). The `standard` template still asks before it merges, and `fast` stops at the pull request. `autonomous` does not ask.
2. **A run can stop at its budget.** When it has spent what was planned, it waits. Continue it with `shipwright pipeline approve <stage>`.
3. **Old receipts no longer verify.** `prove attest --verify` and the other `verify` commands accept only receipts sealed by a key you trust: this machine's own, or a public key in `~/.shipwright/trusted-keys/`.
4. **Commands without input refuse to pass.** A `verify` command exits with 2 when you give it nothing to check. Update scripts that relied on the old behavior.

---

## 7.x to 15.0

v8 to v15 add commands and one new gate. They don't remove any command that 7.0 supported in TypeScript.

### 1. Check how you installed

Shipwright is published only through GitHub. The `shipwright-cli` package on npm stays at 3.3.0, so `npm install -g shipwright-cli@latest` downgrades you. Use one of the ways under [Apply Upgrade](#apply-upgrade) instead. The Homebrew tap was stuck on 2.2.1 for a long time, so run `brew update` first if you installed with Homebrew.

### 2. Expect a new gate before every pull request (v12)

The `pr` stage now blocks when a change looks like it games its spec, breaks the information-flow policy, or exceeds its autonomy limits. `--skip-gates`, `--headless` and `--ci` don't turn it off. If a run stops in `pr`, the reason is printed in the stage output.

### 3. Update scripts that call `scripts/sw-*.sh`

v11.1 deleted the last of the legacy command scripts, such as `scripts/sw-pipeline.sh` and `scripts/sw-daemon.sh`. Call `shipwright <command>` instead.

### 4. Optional tools for the new verifiers

| Commands | Needs |
| --- | --- |
| `prove bitvec` | `z3` |
| `prove dual-kernel` | Rust |
| `prove binary`, `prove tcb`, `prove sandbox` | Rust and Linux |
| `prove lean` | Lean 4 |
| `prove attest`, `prove dual-kernel --lean4-bridge` | Rust, Lean 4 and Linux |

`shipwright demo` runs 12 checks with no API key. Most need only Bun and Z3. Nine also need Rust or Lean 4, and some of those need Linux. A missing tool shows as a failed check, and the demo then ends with "VERIFICATION FAILED".

After each upgrade, delete `~/.shipwright/native-target`, and `native/*/target` in a source checkout. Shipwright reuses Rust tools it has already built, so old ones can make new options fail.

---

## 6.x to 7.0

Shipwright 7.0 introduces the **Zero-Human-Code-Review, Proof-Carrying Autonomous Software Factory (ADR-0031)** (`119` registered TypeScript CLI commands, `6/6` live Z3 theorems including `PCC-001`, and a `246`-LOC zero-dependency PCC merge kernel).

### 1. Run the 10-Stage Zero-Setup Proof (`shipwright demo`)

Verify your local install (including live Z3 `6/6`, Z3 `unsat`-core spec contradiction detection, PatchGuard `CVE-2007-4559`, SatisFix `100%`, `< 250`-LOC PCC kernel `8/8`, and progressive canary rollback) with zero API keys:

```bash
shipwright demo
```

### 2. New v7.0 Commands & Telemetry

These commands were [removed after v20](https://sethdford.github.io/shipwright/guides/removed-commands/).

- `shipwright spec compile | check --file <spec.md>` — compiles Markdown specs into `REQ-NNN` atoms + Z3 `:produce-unsat-cores true` satisfiability proofs.
- `shipwright satisfix verify --spec <spec.json> --evidence <ev.json>` — enforces 100% `REQ-NNN` proof binding and scans diffs for satisficing shortcuts.
- `shipwright exception check --base main` — classifies diffs for `zero_human_review` vs. `human_exception_required` (specs, verification kernel, irreversible boundaries).
- `shipwright shadow mine | replay | compare` — mines runtime invariants and proves zero unintended behavioral drift against baseline traffic.
- `shipwright pcc init | verify --bundle <bundle.json>` — evaluates all 8 proof gates in the `< 250`-LOC PCC merge kernel (`ALLOW_ZERO_HUMAN_MERGE` / `REQUIRE_HUMAN_EXCEPTION` / `REJECT_PROOF_FAILED`).
- `shipwright canary evaluate --stage <1|10|50|100> --error-pct <n> --p99-ms <n> --samples <n>` — SLO-gated progressive rollout that compiles breaches into permanent `@smt-invariant`s.
- `GET /api/frontier/v7` — live v7.0 Zero-Human-Review Readiness scorecard (`6` pillars, `6/6` Z3 theorems, `8` PCC gates).
- `POST /api/webhook/github` — GitHub webhook with a verified HMAC-SHA256 signature. It wakes the daemon.

---

## 5.x to 6.0

Shipwright 6.0 completed the **100/100 TypeScript-on-Bun DDD architecture** (`0` remaining bash commands) and introduced **v6.0 Beyond-the-Frontier pillars (ADR-0029)** plus **7 formally verified safeguards (ADR-0030)**.

### 1. Optional: Install `z3` for Live Formal Proofs & PatchGuard 10-CVE

`shipwright prove --preset all`, `--synthesize <file.ts>`, and `--cve <file.ts>` execute real Z3 SMT-LIB2 proofs (including anti-vacuity precondition checks and 10 real CVE templates).

```bash
# Ubuntu / Debian
sudo apt-get update && sudo apt-get install -y z3

# macOS
brew install z3

# Verify all 5 built-in formal invariants
shipwright prove --preset all
```

### 2. Model Routing & Second Reviewer

- **`SHIPWRIGHT_ROUTER` now defaults to `apply`** (sole model authority, `#8813`). `SW_LEGACY_MODEL_ROUTING` has been retired.
- **Second reviewer (`#8994`, ADR-0066):** set `SHIPWRIGHT_MULTI_MODEL=1` and `OPENAI_API_KEY`, `GEMINI_API_KEY` or `SHIPWRIGHT_LOCAL_LLM_URL`, and the pipeline's review stage ends with a review by that model. The change and its description are then sent to that company. With Claude alone nothing changes.

### 3. New v6.0 Commands & Telemetry

These commands were [removed after v20](https://sethdford.github.io/shipwright/guides/removed-commands/).

- `shipwright guard check | simulate | bft` — RefineAct pre-execution safety automaton + BFT-SpecGuard asymmetric deterministic veto (`~/.shipwright/guard-audit.jsonl`).
- `shipwright twin plan | verify | chaos` — ephemeral loopback HTTP production-twin sandboxes.
- `shipwright escalate assess | brief` — Dim-Factory risk-calibrated 30-second Human Decision Briefs.
- `shipwright self-play run | curriculum` — grounded 4-agent SAGE self-play.
- `GET /api/frontier/v6` — live v6.0 Control Plane telemetry (MGM generation, PatchGuard CVEs proved, BFT vetoes, SAGE rounds, `μ > λ` queue stability).

---

## 4.x to 5.0

- **M3 Multi-Machine Postgres Durability:** set `SHIPWRIGHT_DATABASE_URL=postgres://...` on every machine. Their daemons then take issues from one queue and share the costs, the daily budget and the run history. The web dashboard shows the runs of all machines, but its stop buttons and emergency brake reach only runs on its own machine. Use one database for each repository (ADR-0005, ADR-0067).
- **v5.0 Level 5 Autonomy commands:** `shipwright prove` (Z3 + optional Anthropic Rattle/AnTT backend), `shipwright mcp-server`, `shipwright a2a`. The other v5.0 commands were [removed after v20](https://sethdford.github.io/shipwright/guides/removed-commands/).
- **Anti-gaming worktrees:** agent worktrees automatically scrub git history (`SHIPWRIGHT_ANTIGAMING_SCRUB`).

---

## 4.0 to 4.1

1. **Patch handoff is on by default (ADR-0011):** build agents work in disposable clones with zero GitHub credentials and submit judged patches.
2. **Dashboard RBAC is enforced on all mutating routes (`#8736`):** default role is `viewer` (never `admin`); mutating calls without operator/admin role return `403` (`role_forbidden`). Add explicit entries in `rbac.json` or set `DASHBOARD_REPO`.
3. **Exposed dashboards refuse PAT sign-in (`#8736`):** binding outside `127.0.0.1` requires GitHub OAuth + `SHIPWRIGHT_FLEET_TOKEN` (see [dashboard-exposure.md](dashboard-exposure.md)).

---

## 3.x to 4.0

1. **Install Bun 1.2.19+:** `bun.lock` is the root lockfile (`bun install` replaces `npm install`).
2. **Dashboard binds `127.0.0.1` by default:** opt in to remote binding via `SW_DASHBOARD_HOST=0.0.0.0` with GitHub OAuth + RBAC ([dashboard-exposure.md](dashboard-exposure.md)).
3. **Fleet invites drop CLI tokens:** pass tokens via stdin or `--token-file` (`shipwright connect join --url <url> --token-file ~/.shipwright/invite-token`).
4. **Zero agent GitHub credentials & sandbox policy:** agents never receive `GH_TOKEN`/`GITHUB_TOKEN` (F9) and run under `config/agent-permissions.json` (`bubblewrap` + `socat` on Linux).
5. **Model aliases (`config/models.json`):** use `opus`, `sonnet`, or `haiku` instead of `ANTHROPIC_MODEL`.
6. **Untracked `.claude/` runtime state:** if upgrading an older branch that committed loop logs, run `git rm --cached -r --ignore-unmatch .claude/loop-logs .claude/loop-state.md`.

---

## Apply Upgrade

```bash
# Source checkout: everything, including the dashboard
git fetch --tags && git checkout v20.0.1
bun install && bun run dashboard:build && bun link

# Or the CLI only (no dashboard bundle)
bun add -g github:sethdford/shipwright#v20.0.1

# Or with the curl installer, which replaces its own older install
curl -fsSL https://raw.githubusercontent.com/sethdford/shipwright/main/scripts/install-remote.sh | bash

# Or with Homebrew
brew update && brew upgrade shipwright

# Verify
shipwright --version
shipwright doctor
```
