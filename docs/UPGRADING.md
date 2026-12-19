# Upgrading Shipwright

## 5.x to 6.0

Shipwright 6.0 completes the **100/100 TypeScript-on-Bun DDD architecture** (`112` CLI commands, `0` remaining bash commands) and introduces **v6.0 Beyond-the-Frontier pillars (ADR-0029)** plus **7 formally verified safeguards (ADR-0030)**.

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

### 2. Model Routing & Hard Reviewer Decorrelation

- **`SHIPWRIGHT_ROUTER` now defaults to `apply`** (sole model authority, `#8813`). `SW_LEGACY_MODEL_ROUTING` has been retired.
- **Reviewer/Judge model-family decorrelation (`#8994`):** configure an alternative provider (`GEMINI_API_KEY`, `OPENAI_API_KEY`, or `SHIPWRIGHT_LOCAL_LLM_URL`) for independent review/judge stages, or pass `SHIPWRIGHT_ALLOW_CORRELATED_REVIEW=1` explicitly when operating single-provider.

### 3. New v6.0 Commands & Telemetry

- `shipwright guard check | simulate | bft` — RefineAct pre-execution safety automaton + BFT-SpecGuard asymmetric deterministic veto (`~/.shipwright/guard-audit.jsonl`).
- `shipwright twin plan | verify | chaos` — ephemeral loopback HTTP production-twin sandboxes.
- `shipwright escalate assess | brief` — Dim-Factory risk-calibrated 30-second Human Decision Briefs.
- `shipwright self-play run | curriculum` — grounded 4-agent SAGE self-play.
- `GET /api/frontier/v6` — live v6.0 Control Plane telemetry (MGM generation, PatchGuard CVEs proved, BFT vetoes, SAGE rounds, `μ > λ` queue stability).

---

## 4.x to 5.0

- **M3 Multi-Machine Postgres Durability:** set `SHIPWRIGHT_MODE=m3` and `SHIPWRIGHT_DATABASE_URL=postgres://...` to run stateless pull workers on shared PostgreSQL 16 (ADR-0005, ADR-0026).
- **v5.0 Level 5 Autonomy commands:** `shipwright prove` (Z3 + optional Anthropic Rattle/AnTT backend), `shipwright sre`, `shipwright lead`, `shipwright immune`, `shipwright merge-train`, `shipwright mcp-server`, `shipwright a2a`.
- **Anti-gaming worktrees:** agent worktrees automatically scrub git history (`SHIPWRIGHT_ANTIGAMING_SCRUB`).

---

## 4.0 to 4.1

1. **Patch handoff is on by default (`SW_PATCH_HANDOFF=true`, ADR-0011):** build agents work in disposable clones with zero GitHub credentials and submit judged patches.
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
# Package install
bun add -g shipwright-cli@latest
# or: npm install -g shipwright-cli@latest

# Source checkout
git pull && bun install && ./install.sh

# Verify installation & environment
shipwright doctor
```
