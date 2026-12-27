# Shipwright Documentation

Navigation hub for all Shipwright docs. Start here or jump to a section.

---

## Root Documentation

| Doc                                          | Purpose                                             |
| -------------------------------------------- | --------------------------------------------------- |
| [../README.md](../README.md)                 | Project overview, quick start, features             |
| [../STRATEGY.md](../STRATEGY.md)             | Vision, priorities, technical principles            |
| [../CHANGELOG.md](../CHANGELOG.md)           | Version history                                     |
| [UPGRADING.md](UPGRADING.md)                 | Upgrading guide (3.x through 20.0)                  |
| [../SECURITY.md](../SECURITY.md)             | Vulnerability disclosure & enforced trust boundaries|
| [reference/legacy-guide.md](reference/legacy-guide.md) | Legacy bash command reference                       |

---

## Architecture, Decisions and Safety

| Doc | Purpose |
| --- | --- |
| [architecture.md](architecture.md) | 11 DDD bounded contexts, layers, F1–F12 fitness rules, M1–M3 durability |
| [adr/README.md](adr/README.md) | Index of architecture decisions (ADR-0001 to ADR-0090) and how they fit together |
| [reference/switches.md](reference/switches.md) | Every pipeline switch and ablation arm, with defaults and where it is read |
| [reference/cli.md](reference/cli.md) | Generated help for all 143 TypeScript commands (`bun run docs:gen`) |
| [reference/dependency-graph.md](reference/dependency-graph.md) | Generated import graph |
| [benchmark/README.md](benchmark/README.md) | Running and publishing the head-to-head benchmark |
| [benchmark/public.md](benchmark/public.md) | Rules and results of the public benchmark against plain Claude Code |
| [safety-runbook.md](safety-runbook.md) | Operator runbook for the dispatch gates (ADR-0007) |
| [dashboard-exposure.md](dashboard-exposure.md) | Exposing the dashboard: auth, fleet token, roles |
| [../.shipwright/lessons/README.md](../.shipwright/lessons/README.md) | Repository lesson format and the self-improvement loop |

### Proof, verification and safety at a glance

| Feature | Command | Decision | User guide |
| --- | --- | --- | --- |
| Experimental engines, and a check of one file (v19, v20) | `moonshots demo\|verify` | [Changelog](../CHANGELOG.md) | [v19 and v20](https://sethdford.github.io/shipwright/guides/v19-v20-frontier-engines/) |
| Proofs for runs of any length, enclave quotes, service topologies, fault traces, autopilot (v18) | `protocol --inductive`, `zk --circuit`, `enclave`, `compose`, `chaos`, `autopilot` | [ADR-0043](adr/0043-v18-inductive-zk-enclave-autopilot.md) | [v18](https://sethdford.github.io/shipwright/guides/v18-inductive-zk-enclave-autopilot/) |
| Protocols, selective disclosure, runtime drift, API contracts, proof mesh (v17) | `protocol`, `zk`, `runtime`, `contract`, `mesh` | [ADR-0042](adr/0042-v17-distributed-temporal-zk-runtime-mesh.md) | [v17](https://sethdford.github.io/shipwright/guides/v17-distributed-zk-runtime-mesh/) |
| Checks beyond code: operations, data, infrastructure, releases, migrations, compliance (v16) | `ops`, `data`, `iac`, `supply-chain`, `migrate`, `comply` | [ADR-0041](adr/0041-v16-universal-control-plane-enterprise-packs.md) | [v16](https://sethdford.github.io/shipwright/guides/v16-universal-control-plane/) |
| Lean-to-Rust proof bridge, CET audit, hermetic sandbox, machine receipts (v15) | `prove dual-kernel --lean4-bridge`, `prove attest`, `guard sandbox --hermetic`, `pcc verify --machine-tcb` | [ADR-0040](adr/0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md) | [v14 and v15](https://sethdford.github.io/shipwright/guides/v14-v15-machine-verified-tcb/) |
| Lean 4, Rust, bit-vector and ELF64 verifiers, `seccomp-bpf` sandbox (v14) | `prove lean\|dual-kernel\|bitvec\|binary\|tcb`, `guard sandbox` | [ADR-0039](adr/0039-v14-lean4-and-machine-level-tcb.md) | [v10 to v15](https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/) |
| Spec probe and repair, spec lock, gate mutation, tail-risk bounds (v13) | `spec probe\|repair`, `guard lock`, `eval mutate-gates\|probes`, `canary dro` | [ADR-0038](adr/0038-v13-ai-research-verified-autonomy.md) | [v10 to v15](https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/) |
| Pre-PR assurance gate, information flow, causal analysis, offline replay (v12) | `spec vir\|challenge`, `guard ifc\|envelope`, `sre causal`, `merge-train crdt`, `route topology`, `replay effect` | [ADR-0037](adr/0037-proof-carrying-causal-singularity-v12.md) | [v10 to v15](https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/) |
| Verifier audit, workflow crystallizer, skill audit (v11) | `eval audit`, `optimize crystallize`, `rules audit-skills` | [ADR-0036](adr/0036-shipwright-v11-self-compiling-verifier-audited-factory.md) | [v10 to v15](https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/) |
| Tool-call monitor, rule evolution, semantic merge check (v10) | `mcp-server`, `rules evolve` | [ADR-0035](adr/0035-shipwright-v10-se3-verified-reference-monitor.md) | [v10 to v15](https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/) |
| Fuzzing, harness overhead, guard synthesis (v9) | `fuzz`, `harness`, `guard synthesize` | [ADR-0034](adr/0034-shipwright-v9-post-frontier-2027.md) | [v9.0 Post-Frontier](https://sethdford.github.io/shipwright/guides/v9-post-frontier/) |
| Spec faithfulness, boundary checks, release campaigns (v8) | `spec faithfulness\|clarity\|milestones`, `boundary`, `campaign` | [ADR-0033](adr/0033-shipwright-v8-beyond-2026-frontier.md) | [v8.0 Beyond-Frontier](https://sethdford.github.io/shipwright/guides/v8-beyond-frontier/) |
| v7.0 Zero-Human-Review & `<250`-LOC PCC Kernel | `spec`, `satisfix`, `exception`, `shadow`, `pcc`, `canary`, `demo` | [ADR-0031](adr/0031-v7-zero-human-code-review-pcc.md) | [v7.0 Zero-Human-Review](https://sethdford.github.io/shipwright/guides/v7-zero-human-review/) |
| Delivery scorecard, eval ratchet | `scorecard`, `eval` | ADR-0009 | [Proof Engine](https://sethdford.github.io/shipwright/guides/proof/) |
| Head-to-head benchmark | `bench` | [ADR-0013](adr/0013-head-to-head-benchmark.md) | [Proof Engine](https://sethdford.github.io/shipwright/guides/proof/#head-to-head-benchmark) |
| Merge verifier | `verify` | [ADR-0012](adr/0012-learned-merge-verifier.md) | [Verification](https://sethdford.github.io/shipwright/guides/verification/#3-merge-verifier) |
| Tournament mode | `tournament` | (PR #8744) | [Verification](https://sethdford.github.io/shipwright/guides/verification/#2-tournament-builds) |
| Spec-first acceptance tests | `acceptance` | [ADR-0015](adr/0015-spec-first-acceptance-tests.md) | [Verification](https://sethdford.github.io/shipwright/guides/verification/#1-spec-first-acceptance-tests) |
| Compute router & second reviewer | `route`, `model-route` | [ADR-0014](adr/0014-adaptive-compute-router.md), [ADR-0026](adr/0026-multi-model-mcp-sigstore-microvm.md) | [Intelligence](https://sethdford.github.io/shipwright/guides/intelligence/#adaptive-compute-router) |
| Repository world model | `repomodel` | [ADR-0016](adr/0016-repository-world-model.md) | [Intelligence](https://sethdford.github.io/shipwright/guides/intelligence/#repository-world-model) |
| Lessons and governance | `governance` | [ADR-0010](adr/0010-repository-lessons-and-governance-pack.md) | [Governance](https://sethdford.github.io/shipwright/guides/governance/) |
| Patch handoff, untrusted input, dashboard roles | (pipeline, dashboard) | [ADR-0011](adr/0011-patch-handoff-trust-boundary.md) | [Trust Boundary](https://sethdford.github.io/shipwright/guides/trust-boundary/) |
| Signed SLSA / Sigstore receipts & trust gate | `trust` | [ADR-0021](adr/0021-signed-proof-attestations-and-trust-gate.md), [ADR-0026](adr/0026-multi-model-mcp-sigstore-microvm.md) | [Trust & Attestations](https://sethdford.github.io/shipwright/guides/trust-and-attestations/) |
| Z3 `6/6` / Rattle proofs, SpecGuard & PatchGuard 10-CVE | `prove` | [ADR-0027](adr/0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md), [ADR-0028](adr/0028-rattle-antt-verification-backend-and-ts-ipc-bridge.md), [ADR-0030](adr/0030-formally-verified-ai-research-safeguards.md), [ADR-0031](adr/0031-v7-zero-human-code-review-pcc.md) | [Formal Verification](https://sethdford.github.io/shipwright/guides/formal-verification/) |
| RefineAct, BFT-SpecGuard, Twins, DecisionDiff, Claim DAG & BOED | `guard`, `twin`, `escalate` | [ADR-0029](adr/0029-v6-beyond-the-frontier.md), [ADR-0030](adr/0030-formally-verified-ai-research-safeguards.md) | [v6.0 Safeguards](https://sethdford.github.io/shipwright/guides/v6-safeguards/) |
| MGM evolution, BH-FDR, slashing & SAGE self-play | `evolve-harness`, `self-play` | [ADR-0025](adr/0025-reflective-pareto-evolution-and-otel-holdouts.md), [ADR-0029](adr/0029-v6-beyond-the-frontier.md), [ADR-0030](adr/0030-formally-verified-ai-research-safeguards.md) | [Self-Evolving Factory](https://sethdford.github.io/shipwright/guides/self-evolving-factory/) |

---

## docs/ Sections

### Strategy & GTM

| Doc                                                                  | Purpose                                               |
| -------------------------------------------------------------------- | ----------------------------------------------------- |
| [strategy/README.md](strategy/README.md)                             | Strategic docs index — market research, brand, GTM    |
| [strategy/01-market-research.md](strategy/01-market-research.md)     | Market size, competitive landscape, customer segments |
| [strategy/02-mission-and-brand.md](strategy/02-mission-and-brand.md) | Mission, vision, brand positioning, messaging         |
| [strategy/03-gtm-and-roadmap.md](strategy/03-gtm-and-roadmap.md)     | Go-to-market, 4-phase roadmap, success metrics        |

### Team Patterns (Wave-Style)

| Doc                                                                      | Purpose                                       |
| ------------------------------------------------------------------------ | --------------------------------------------- |
| [patterns/README.md](patterns/README.md)                                 | Wave patterns index — parallel agent work     |
| [patterns/feature-implementation.md](patterns/feature-implementation.md) | Multi-component feature builds                |
| [patterns/research-exploration.md](patterns/research-exploration.md)     | Codebase exploration                          |
| [patterns/test-generation.md](patterns/test-generation.md)               | Test coverage campaigns                       |
| [patterns/refactoring.md](patterns/refactoring.md)                       | Large-scale transformations                   |
| [patterns/bug-hunt.md](patterns/bug-hunt.md)                             | Tracking complex bugs                         |
| [patterns/audit-loop.md](patterns/audit-loop.md)                         | Self-reflection and quality gates in the loop |

### tmux Research

| Doc                                                                                              | Purpose                                   |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| [tmux-research/TMUX-RESEARCH-INDEX.md](tmux-research/TMUX-RESEARCH-INDEX.md)                     | Index and reading guide                   |
| [tmux-research/TMUX-BEST-PRACTICES-2025-2026.md](tmux-research/TMUX-BEST-PRACTICES-2025-2026.md) | Configuration bible                       |
| [tmux-research/TMUX-ARCHITECTURE.md](tmux-research/TMUX-ARCHITECTURE.md)                         | Visual architecture, integration patterns |
| [tmux-research/TMUX-QUICK-REFERENCE.md](tmux-research/TMUX-QUICK-REFERENCE.md)                   | Fast lookup, keybindings                  |
| [tmux-research/TMUX-AUDIT.md](tmux-research/TMUX-AUDIT.md)                                       | Shipwright tmux config audit report       |

### Platform & AGI

| Doc                                                  | Purpose                                     |
| ---------------------------------------------------- | ------------------------------------------- |
| [AGI-PLATFORM-PLAN.md](AGI-PLATFORM-PLAN.md)         | Phased refactor for autonomous product dev  |
| [AGI-WHATS-NEXT.md](AGI-WHATS-NEXT.md)               | Gaps, not-yet-implemented, E2E audit status |
| [PLATFORM-TODO-BACKLOG.md](PLATFORM-TODO-BACKLOG.md) | TODO/FIXME/HACK triage backlog              |
| [config-policy.md](config-policy.md)                 | Policy config schema and usage              |

### Reference & Troubleshooting

| Doc                                                            | Purpose                                             |
| -------------------------------------------------------------- | --------------------------------------------------- |
| [TIPS.md](TIPS.md)                                             | Power user tips, team patterns                      |
| [KNOWN-ISSUES.md](KNOWN-ISSUES.md)                             | Tracked bugs and workarounds                        |
| [definition-of-done.example.md](definition-of-done.example.md) | Template for `shipwright loop --definition-of-done` |

---

## .claude/ Agent Definitions

| File                                                                 | Purpose                                                                 |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [../.claude/DEFINITION-OF-DONE.md](../.claude/DEFINITION-OF-DONE.md) | Pipeline completion checklist                                           |
| [../.claude/agents/](../.claude/agents/)                             | Subagents (reviewer, verifier, porter, doc-fleet-agent)                 |

---

## See Also

- [../CHANGELOG.md](../CHANGELOG.md) — Version history and release notes
- **Release automation** — Prefer CLI: `shipwright version bump <x.y.z>`, `shipwright version check`. Scripts: `scripts/update-version.sh`, `scripts/check-version-consistency.sh`, `scripts/build-release.sh`. A `v*` tag builds and publishes only after the Test, TypeScript check, E2E smoke and release bake workflows pass on the tagged commit (`tools/arch/release-gate.ts` keeps it that way), so a release takes about five hours. The release then installs itself with `curl`, Homebrew and Bun on Linux and macOS, and fails if one of them does not give the new version. The Homebrew formula lives in `homebrew/shipwright.rb`; the tap copies it, so change it here. Website footer reads version from repo `package.json` at build time.
- [demo/README.md](../demo/README.md) — Demo app for pipeline testing
- [claude-code/CLAUDE.md.shipwright](../claude-code/CLAUDE.md.shipwright) — Downstream repo template
- [.github/pull_request_template.md](../.github/pull_request_template.md) — PR checklist
