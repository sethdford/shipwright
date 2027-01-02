# Architecture decision records

Each record states one decision, why it was made, and what it costs. Add one with the
`write-adr` skill when you choose between approaches that a later contributor would otherwise
re-debate. Records are numbered in the order they were agreed, and a number is never reused.

**Agents read these.** The governance brief (ADR-0010) puts the Decision section of every ADR
in force into the build prompt, read from the base commit. `proposed`, `draft`, `superseded`,
`deprecated`, `rejected`, `retired` and `withdrawn` records are left out; anything else, including a record
with no status, is in force. Changing a status therefore changes
what agents are told, so do it in its own reviewed PR.

## Index

| #                                                            | Decision                                                                                                     | Status   | Area         |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | -------- | ------------ |
| [0001](0001-typescript-on-bun.md)                            | TypeScript on Bun                                                                                            | accepted | Platform     |
| [0002](0002-modular-monolith.md)                             | Modular monolith with Clean Architecture                                                                     | accepted | Platform     |
| [0003](0003-claude-agent-sdk.md)                             | Claude Agent SDK behind one port                                                                             | accepted | Agents       |
| [0004](0004-strangler-with-parity-oracle.md)                 | Strangler migration with bash suites as the parity oracle                                                    | accepted | Migration    |
| [0005](0005-durability-contract-and-deployment-modes.md)     | Durability contract and three deployment modes                                                               | accepted | Platform     |
| [0006](0006-agent-sandbox-isolation.md)                      | Non-root, read-only, network-isolated agent sandbox and model decorrelation                                  | proposed | Safety       |
| [0007](0007-safety-controls.md)                              | Safety controls gate every dispatch                                                                          | accepted | Safety       |
| [0008](0008-fitness-functions-everywhere.md)                 | Fitness functions everywhere, with ratchets for legacy code                                                  | accepted | Quality      |
| [0009](0009-closed-loop-learning.md)                         | Closed-loop learning: measured, gated, and outside the agent's reach                                         | proposed | Learning     |
| [0010](0010-repository-lessons-and-governance-pack.md)       | Repository lessons and a governance pack, read from the base commit (amendment 1: the self-improvement loop) | accepted | Governance   |
| [0011](0011-patch-handoff-trust-boundary.md)                 | Agent output crosses into the trusted pipeline only as a patch                                               | proposed | Safety       |
| [0012](0012-learned-merge-verifier.md)                       | A learned merge verifier, gated by its own calibration                                                       | accepted | Quality      |
| [0013](0013-head-to-head-benchmark.md)                       | Head-to-head benchmark: Shipwright against bare Claude Code on hidden tests                                  | proposed | Quality      |
| [0014](0014-adaptive-compute-router.md)                      | Adaptive compute router: route by difficulty, log every decision, apply only by opt-in                       | accepted | Intelligence |
| [0015](0015-spec-first-acceptance-tests.md)                  | Spec-first acceptance tests: proven red, locked, and the build gate                                          | accepted | Planning     |
| [0016](0016-repository-world-model.md)                       | A repository world model that agents query through tools                                                     | accepted | Intelligence |
| [0017](0017-pr-steward.md)                                   | A PR steward fixes failing CI and answers review comments after the PR opens                                 | accepted | Delivery     |
| [0018](0018-outcome-trained-critic-and-adaptive-attempts.md) | Outcome-trained critic and adaptive attempts: label by code survival, stop early only when trusted           | accepted | Quality      |
| [0019](0019-run-the-app-proof.md)                            | Run-the-app proof in the PR, inside the trust boundary                                                       | accepted | Quality      |
| [0020](0020-agent-built-environments.md)                     | Agent-built, cached run environments                                                                         | accepted | Platform     |
| [0021](0021-signed-proof-attestations-and-trust-gate.md)     | Cryptographic SLSA ProofReceipt attestations and 3-tier trust gate                                           | accepted | Delivery     |
| [0022](0022-durability-dst-and-spec-properties.md)           | Deterministic Simulation Testing for Durability and spec-to-property synthesis                               | accepted | Verification |
| [0023](0023-exploit-gated-redteam-and-mcp-pinning.md)        | Exploit-gated adversarial security and MCP/skill supply-chain pinning                                        | accepted | Security     |
| [0024](0024-a2a-v1-protocol-and-model-roi.md)                | Linux Foundation A2A v1.0 protocol and per-model ROI attribution                                             | accepted | Interop      |
| [0025](0025-reflective-pareto-evolution-and-otel-holdouts.md) | Reflective Pareto harness evolution and closed-loop OTel holdout compilation                                | accepted | Evolution    |
| [0026](0026-multi-model-mcp-sigstore-microvm.md)             | Multi-model routing, native MCP server, keyless Sigstore, OTLP canary rollback, and MicroVM sandboxes        | accepted | Platform     |
| [0027](0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md) | Shipwright v5.0: Neuro-Symbolic Z3 proofs, Autonomous SRE, AI Lead/spec-sync, Immune System & Merge Train | accepted | Autonomy     |
| [0028](0028-rattle-antt-verification-backend-and-ts-ipc-bridge.md) | Optional Anthropic Rattle/AnTT verification backend and TypeScript JSON-IPC sidecar bridge | accepted | Verification |
| [0029](0029-v6-beyond-the-frontier.md) | Shipwright v6.0: MGM scaffold evolution, auto spec-synth, production twins, RefineAct guard, Dim-Factory & SAGE self-play | accepted | Frontier |
| [0030](0030-formally-verified-ai-research-safeguards.md) | Formally verified safeguards: SpecGuard anti-vacuity/spec-lock, PatchGuard 10-CVE Z3, DecisionDiff, Claim DAG, BFT-SpecGuard, Kill-First BOED, BH-FDR & Queue Stability | accepted | Verification |
| [0031](0031-v7-zero-human-code-review-pcc.md) | Shipwright v7.0: Zero-Human-Code-Review, Proof-Carrying Change (<250-LOC PCC Kernel, Z3 Spec Compiler, SatisFix, Review-by-Exception, Shadow Twin & Progressive Canary) | accepted | Autonomy |
| [0032](0032-ai-research-v16-frontier-integration.md) | AI-Research v16 Frontier Integration: CertifiedCascade (Clopper–Pearson UCB), AutoSpec-Diff Z3, ProofGlass Transitive Taint, ProofSquash Blueprints & SpecGuard Pro Polyglot SARIF 2.1.0 | accepted | Frontier |
| [0033](0033-shipwright-v8-beyond-2026-frontier.md) | Shipwright v8.0 Beyond-Late-2026-Frontier: 4-Bucket Spec Faithfulness, PASAC 5-Layer BAS, SWE-Verifier Selective Step Gate, SGVR Clarity, SWE-EVO Multi-PR Campaigns, Socratic Rules & Hybrid PQ Receipts | accepted | Frontier |
| [0034](0034-shipwright-v9-post-frontier-2027.md) | Shipwright v9.0 Post-Late-2026-Frontier: SWE-Fuzz, HarnessTax Auto-Pruner, Anti-Inflation ExpGraph, Z3 Synthesized Runtime Guards, Counterfactual Credit + ToM-SWE & AlphaEvolve Equivalence | accepted | Frontier |
| [0035](0035-shipwright-v10-se3-verified-reference-monitor.md) | Shipwright v10.0 SE 3.0: TAP Formally Verified Reference Monitor, MemTrace Provenance Memory, Schwarz Obligation-Local Proof Repair, RuleEvolve CLI & Pre-Merge Semantic Conflict Verifier | accepted | Frontier |
| [0036](0036-shipwright-v11-self-compiling-verifier-audited-factory.md) | Shipwright v11.0 Self-Compiling, Verifier-Audited Factory: CVDP-Verified Auditor, Neuro-Symbolic Workflow Crystallizer, Repo2Skill-Evo Skill-Rot Detector, Symbolic Path Explorer & Shared-Blackboard Teams | accepted | Frontier |
| [0037](0037-proof-carrying-causal-singularity-v12.md) | Shipwright v12.0 Proof-Carrying, Non-Interferent, Causal Singularity: VIR-1 (Z3+Lean 4+TS+Contrapuntal), Spec Satisficing, Purpose-Compiled IFC, Assurance Envelopes, Causely SCM, AST-CRDT, Effect-Kernel Replay, Topology & Ouroboros | accepted | Frontier |
| [0038](0038-v13-ai-research-verified-autonomy.md) | Shipwright v13.0 AI-Research v39.1.0 Verified Autonomy: Pre-Execution Honesty Spec Lock, Live Gate Mutator, Z3 `#probe` + B1–B8 Claim Gate, Rust Dual-Kernel + LRAT Verifier, De Bruijn AST + `invariant_probes`, AutoSpec-Fix CEGAR & Wasserstein-1 DRO TailCVaR | accepted | Frontier |
| [0039](0039-v14-lean4-and-machine-level-tcb.md) | Shipwright v14.0 Lean 4 Machine-Checked TCB & Machine-Level Verification: Rust Full CIC Kernel, 25 Lean 4 TCB Theorems (`--trust=0`), `QF_BV` Bit-Vector + LRAT Prover, ELF64/x86-64 Binary Verifier, Z3-Proved `seccomp-bpf` Kernel Sandbox & Minimal Native Rust TCB | accepted | Frontier |
| [0040](0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md) | Shipwright v15.0 Closed-Loop Lean 4 ↔ Rust CIC Bridge, ELF64 Intel CET (`IBT`/`SHSTK`), Hermetic `rlimit`/Namespace `seccomp-bpf` Sandbox & Post-Quantum `WOTS-SHA256-w16` Signed Machine ProofReceipts | accepted | Frontier |
| [0041](0041-v16-universal-control-plane-enterprise-packs.md) | Shipwright v16.0 Universal Formally Verified Autonomous Control Plane: 6 Enterprise Domain Packs (`ops`, `data`, `iac`, `supply-chain`, `migrate`, `comply`), F10 Fenced Writers, 27 MCP Tools & 34-Stage Demo | accepted | Platform |
| [0042](0042-v17-distributed-temporal-zk-runtime-mesh.md) | Shipwright v17.0 Distributed Temporal Protocol BMC, Zero-Knowledge Selective-Disclosure Proofs, Rust `runtime-guard-rs`, Enterprise Connectors, Z3 Liskov Contract Prover & Federated Proof Mesh (32 MCP Tools, 39-Stage Demo) | accepted | Platform |
| [0043](0043-v18-inductive-zk-enclave-autopilot.md) | Shipwright v18.0 Unbounded k-Induction + Lean 4, Rust 255-bit Arithmetic ZK (`zk-prover-rs`), RFC 6962 + Hardware Enclave Quotes, Assume-Guarantee Compose, ddmin Chaos Synthesizer & Closed-Loop Proof-Carrying Autopilot (36 MCP Tools, 43-Stage Demo) | accepted | Platform |
| [0044](0044-trusted-receipt-seals.md) | Receipts are verified against a trusted key: Ed25519 + ML-DSA-65 seals, Sigstore identity from the certificate, only real evidence is sealed | accepted | Security |
| [0045](0045-no-pass-without-evidence.md) | A check that checked nothing does not pass: sample data only under `demo`, destructive commands stop the PR, missing proof is reported | accepted | Verification |
| [0046](0046-proofs-about-the-shipped-code.md) | Proofs are about the code that runs: Lean and Z3 definitions generated from the safety rules that production calls | accepted | Verification |
| [0047](0047-merge-follows-the-proved-rule.md) | The pipeline merges only what the proved rule allows: evidence for the exact commit, a measured mutation score, otherwise it waits for a person | accepted | Verification |
| [0048](0048-lessons-from-repaired-failures.md) | A lesson is a repair that made a failed check pass; lessons are found by similarity and measured against runs that get none | accepted | Learning |
| [0049](0049-the-steward-resolves-base-conflicts.md) | The steward resolves a conflict with the base branch through the patch handoff; runs start from the current base | accepted | Delivery |
| [0050](0050-a-run-waits-when-its-budget-is-spent.md) | A run waits for a person when it has spent its planned budget; each approval adds the planned amount once | accepted | Delivery |
| [0051](0051-words-ask-a-person-they-do-not-stop-a-change.md) | A finding that only compares words opens the pull request and asks a person; the check reads the request, not the plan | accepted | Delivery |
| [0052](0052-a-broken-deploy-is-rolled-back.md) | `monitor` watches a deploy, and rolls a broken one back when the template says so | accepted | Delivery |
| [0053](0053-adversarial-rounds-block-only-with-a-failing-test.md) | An agent attacks each change with tests; only a failing test that a second look finds fair sends it back | accepted | Delivery |
| [0054](0054-acceptance-tests-get-a-second-reader.md) | Before acceptance tests are locked, a second reader sends back tests that no correct change can pass | accepted | Verification |
| [0055](0055-the-run-retro-files-its-own-issues.md) | The run retro files an issue for each fixable cause that stopped pipeline runs, once a day (at most 3), and a change to what Shipwright may do alone always waits for a person | accepted | Learning |
| [0056](0056-the-merge-record-counts-every-try.md) | The public merge record counts every issue the pipeline tried, from GitHub's own list of runs; "merged with no help" needs the run's word, GitHub's merge time, only pipeline commits and no restart by hand; a paced queue feeds it | accepted | Observability |
| [0057](0057-a-waiting-ci-run-outlives-its-machine.md) | A CI run that waits for a person is kept, and a new machine goes on with it once a person approves | accepted | Delivery |
| [0058](0058-the-engineer-can-object-to-a-locked-test.md) | The engineer can object to a locked acceptance test: an independent reader decides, the writer replaces it at most once, and a person then merges | accepted | Verification |
| [0059](0059-no-answer-is-not-a-finding.md) | A check that gives no answer is asked again at most twice, never sent to the engineer, and never counts as approval | accepted | Verification |
| [0060](0060-the-router-sizes-the-team.md) | The router sizes the team of an issue that nobody sized, within the usual budget and attempts; a test specialist reviews large ones | accepted | Intelligence |
| [0061](0061-only-a-change-that-writes-is-asked-about-repeats.md) | The merge stage asks what a repeated request does only when the change may write, send or start something | accepted | Delivery |
| [0062](0062-a-queued-run-asks-for-its-retry.md) | A failed run that the queue started asks for its own retry, once and behind the same gates; a run that somebody stopped stays stopped | accepted | Delivery |
| [0063](0063-pr-merge-follows-the-pipeline.md) | `pr merge` and `pr patrol` merge only the commit that the pipeline's merge stage allowed; without such a decision a person merges | accepted | Delivery |
| [0064](0064-a-big-issue-becomes-small-ones.md) | An issue that a person allows it for is split into small issues that go through the pipeline one after the other, under the usual merge rule and one shared budget | accepted | Delivery |
| [0065](0065-the-dashboard-asks-shipwright.md) | The dashboard gets the runs from `shipwright dashboard feed`, not from files; its stop buttons ask for a fresh answer first | accepted | Observability |
| [0066](0066-a-model-of-another-company-reviews-last.md) | When another company's model is set up, it reviews each change after Claude; without its verdict there is no approval | accepted | Delivery |
| [0067](0067-shared-postgres-really-shares-the-state.md) | Every command opens the store that the settings name; on a shared Postgres, daemons on several machines take issues from one queue, and an unreachable server is an error | accepted | Orchestration |
| [0068](0068-one-implementation-that-something-starts.md) | Each job has one implementation; CI fails on a bash script that nothing starts and on a documented switch that nothing reads | accepted | Platform |
| [0069](0069-one-size-for-one-issue.md) | One function says how big and how risky an issue is; the router, triage, pm, intelligence and the daemon's queue all use it | accepted | Intelligence |
| [0070](0070-packs-check-plans-and-carry-none-out.md) | `ops`, `data` and `migrate` check a plan and never carry it out; code that no command used is removed | accepted | Enterprise |
| [0071](0071-a-task-of-another-agent-is-an-issue.md) | A task sent over A2A becomes a labelled issue that the daemon builds; its state is read from the runs, and what cannot be done is refused | accepted | Interop |
| [0072](0072-one-implementation-for-a-shared-job.md) | A job that several contexts need has one implementation, in the kernel, an adapter or the context that owns it; a check refuses copies | accepted | All |
| [0073](0073-subtasks-are-built-side-by-side-and-then-as-one.md) | `pipeline start --parallel` builds the subtasks of an issue in waves, each on top of what landed; the whole goal is built and judged after them | accepted | Delivery |
| [0074](0074-speak-a2a-1-0-as-it-is-written.md) | `POST /a2a` and `shipwright a2a` speak A2A 1.0 as the specification has it, checked with the official kit; the older form still works | accepted | Interop |
| [0075](0075-a-loop-can-work-in-a-copy-with-several-agents.md) | `loop --agents N` cuts the goal into parts and builds them side by side in copies; the accepted work lands in the folder as one judged patch | accepted | Delivery |
| [0076](0076-a-control-acts-on-the-run-or-says-that-it-cannot.md) | The dashboard's Approve, Reject, Request Changes, Abort and Kill Switch act on the real run; a control that can't do what it says answers so | accepted | Delivery, Orchestration |
| [0077](0077-word-questions-do-not-hold-a-merge.md) | The questions from comparing the words of a request with the change are listed on the pull request and no longer hold its merge | accepted | Delivery |
| [0078](0078-test-gaps-are-closed-before-the-review.md) | When the tests miss too many wrong versions of a change, an agent gets one round to add tests before the review; the merge rule stays as it is | accepted | Delivery |
| [0079](0079-daemons-of-several-repositories-share-a-store.md) | Daemons of several repositories work side by side on one store: names carry the repository, the budget and the brake are shared | accepted | Orchestration |
| [0080](0080-one-daemon-for-an-organization.md) | One daemon finds, clones and builds the repositories of an organization, with one limit for all | accepted | Orchestration |
| [0081](0081-learning-reads-the-run-history.md) | What the daemon learns is computed from the run history of the repository when it is needed; a slow stage is told | accepted | Learning, Orchestration |
| [0082](0082-a-fleet-shares-its-workers.md) | Each daemon of a fleet works out its share of the workers from what waits in the shared store | accepted | Orchestration |
| [0083](0083-the-second-reader-reports-tests-that-are-too-strict.md) | The second reader also sends back acceptance tests that reject a correct change, and must name that change | accepted | Verification |
| [0084](0084-a-strategic-cycle-proposes-and-a-person-picks.md) | `strategic run` has Claude propose issues from the strategy; a person picks what is built | accepted | Learning |
| [0085](0085-gaps-that-the-review-names-are-closed-beside-the-locked-tests.md) | A gap that the review names in the locked tests gives a test writer one round to add a test beside them; a wrong locked test still waits for a person | accepted | Delivery |
| [0086](0086-reviewers-get-a-map-of-what-the-run-recorded.md) | Reviewers get a map from each requirement to its tests, their results, what failed on the way and what the builder claims, next to the diff | accepted | Delivery |
| [0087](0087-a-pull-request-that-the-steward-changed-is-checked-again.md) | After a fix round the tests, review and audit run again on the new commit, so a new receipt can satisfy the unchanged merge rule | accepted | Delivery |
| [0088](0088-engines-judge-records-that-a-project-makes.md) | Contract, hardware and firmware code is checked in every run, four checks judge a record that the project prints, and the other v19 engines stay out for a stated reason | accepted | Quality, Delivery |
| [0089](0089-a-retry-goes-on-where-the-run-stopped.md) | A retry after the pull request goes on with that run, on a new machine and with the Shipwright of today; auto-retry names the cause that the pipeline gave | accepted | Delivery, Platform |
| [0090](0090-half-the-commands-and-the-same-results.md)     | Commands that no run uses are removed                                                                                                                                    | accepted | Platform          |
| [0091](0091-a-fixed-fault-restarts-what-it-stopped.md) | A fault in Shipwright that stopped a run and is fixed starts that run again, once for each fix, and the retro looks every three hours | accepted | Learning, Platform |
| [0092](0092-what-a-small-issue-does-not-wait-for.md) | A small issue gets no design, the adversarial round asks its question beside the review, the same commit is measured once, and the factory check shares its work evenly | accepted | Delivery, Platform |
| [0093](0093-a-public-benchmark-with-its-rules-written-first.md) | Shipwright and plain Claude Code play one month of SWE-rebench by rules written before the first run, and the result is published either way | accepted | Quality |
| [0094](0094-a-run-that-did-its-work-is-not-thrown-away.md) | A patch lands without the decision record it also changed, "already done" is an answer, and a retry that a gate refused is asked for again | accepted | Delivery, Platform |
| [0095](0095-one-question-one-test-run.md) | A test of an adversarial round runs by itself, a run tests its base once, a team without an architect makes no design, and each stage prints its time and cost | accepted | Delivery |
| [0096](0096-lessons-outlive-the-machine-they-were-learned-on.md) | What a run on GitHub learned goes to the state branch, one file for each run, and the next run loads it | accepted | Learning, Platform |
| [0097](0097-tests-do-not-count-toward-the-size-of-a-change.md) | Lines added to tests and generated docs do not count toward the 150 lines and 6 files that may merge without a person; lines removed from tests do | accepted | Delivery |
| [0098](0098-a-thin-build-with-every-check-outside-it.md) | One agent session can do the whole build, every check stands outside it, and the benchmark adds one stage at a time | accepted | Delivery |
| [0099](0099-transcripts-stay-private-and-a-verifier-earns-its-word.md) | Transcripts are off by default and private, only numbers are published, and a verifier must win on hidden repositories before it may decide | accepted | Quality |
| [0100](0100-only-a-command-that-ran-is-a-fact.md) | Only a command that ran is a fact about a repository, and it is held back as soon as a file under it changes | accepted | Platform |
| [0101](0101-a-rule-comes-with-its-evidence.md) | Rules are found in a repository with their evidence and exceptions, a person merges them, and they hold only while the evidence is there | accepted | Governance |
| [0102](0102-practice-on-merged-changes.md) | An agent can practise on merged changes that hidden tests judge; a lesson is kept only when it made the difference, and no run does this by itself | accepted | Learning |
| [0103](0103-commands-judge-by-past-runs.md) | `predict`, `vitals`, `model-route`, `optimize` and `retro actions` count what earlier runs did, say when they know too little, and change a model only after a trial | accepted | Learning |
| [0104](0104-a-test-that-fails-only-in-the-crowd.md) | A test that fails only while the whole suite runs is asked twice more by itself; when it passes, it does not block, and a person merges | accepted | Delivery |
| [0105](0105-a-change-says-who-asked-for-it.md) | The reviewer names who asked for each part of a change; what nobody asked for goes back once, and then a person decides | accepted | Delivery |
| [0106](0106-the-gates-publish-their-errors.md) | Gates are tried on 400 merged changes and their errors published; the benchmark also counts changes that are ready to merge | accepted | Quality |
| [0107](0107-a-correction-becomes-a-rule.md) | A name that a person replaced in a review becomes a rule whose message names the better one, once a person merges it | accepted | Governance |
| [0108](0108-the-right-to-merge-alone-is-earned.md) | Every merge is followed for 28 days; a kind of change may merge without a person after 5 clean ones, and a bad one takes that away | accepted | Delivery |
| [0109](0109-missing-work-is-measured-and-holds-nothing.md) | One piece at a time is taken out of merged changes to count what the checks notice; the number is published and holds no merge | accepted | Quality |
| [0110](0110-what-a-change-reaches.md) | A new web address, secret, permission, package or downloaded code waits for a person, also when the issue asked for it | accepted | Delivery |

## How the records fit together

**Foundations (0001 to 0005, 0008).** Shipwright is a TypeScript modular monolith on Bun that
replaces the bash scripts one command at a time. Each port must pass the old command's bash
suite first (0004). Run state goes through durability ports so the same code runs on one laptop
or many machines (0005). Architecture rules are executable and ratcheted, never suppressed (0008).

**Safety (0007, 0011).** Every dispatch passes fail-closed gates: a circuit breaker, a retry cap,
a daily budget and intake checks (0007). Agents never hold GitHub credentials, and the build
agent's work reaches the trusted checkout only as a patch that is judged as data first (0011).

**Learning without self-deception (0009, 0010).** Every adaptive decision is logged with its
inputs. Difficulty comes from history, never from the model's own estimate. Adaptation may only
tighten limits, and a policy change ships only when it wins a paired ratchet on the same cases
(0009). Lessons are reviewed text in the repository, given to agents from the base commit. The
self-improvement loop drafts and trials them, but a person merges every status change (0010).

**Proof and verification (0012, 0013, 0018, 0019).** The merge verifier predicts whether a change
will merge and stay merged, and may block on that prediction only after it is calibrated on the
factory's own PRs (0012); code survival replaces bare merge-without-revert as the training label
and lets tournaments stop early only when the critic is trusted (0018). The benchmark compares
Shipwright with bare Claude Code on hidden tests, with paired statistics and a hard budget (0013).
Run-the-app proof boots the changed app inside the trust boundary and attaches visual and log
evidence to the PR (0019).

**Doing the work better (0014, 0015, 0016, 0017, 0020).** The compute router sizes each run by
difficulty (0014) and picks the team of an issue that nobody sized, within the usual budget (0060). Acceptance tests
are written before the code, proven to fail, locked outside the agent's reach, and gate the build
(0015). Agents query a persistent model of the repository instead of grepping from scratch (0016).
After a PR opens, the PR steward triages CI failures, answers review comments and pushes bounded
fixes until green (0017). Cached, agent-built environments hydrate fresh worktrees and services
from a declarative recipe (0020).

**Frontier 2027 & v5.0 Level 5 Autonomy (0021 to 0027).** Every PR receipt is cryptographically
signed in a SLSA/in-toto Ed25519 envelope (or keyless Sigstore/Fulcio OIDC + Rekor DSSE bundle)
with Merkle-hashed agent tool-call provenance and Z3 formal proof certificates, gated by a 3-tier
trust policy (0021, 0026, 0027). Durability invariants are chaos-tested across 100 deterministic
seeds and formally proved with Z3 while specs synthesize executable property tests and enforce
bidirectional spec-code drift via `shipwright lead` / `spec-sync` (0022, 0027). Adversarial
security blocks only on reproducible PoCs while skills/MCP manifests are SHA-256 pinned, agents
run in history-scrubbed MicroVM worktrees, and `shipwright immune` compiles prose rules into
tested `ast-grep` rules (0023, 0026, 0027). External agents interoperate over native MCP and
streaming A2A v1.0 with multi-model ROI routing and speculative semantic merge trains
(`shipwright merge-train`) (0024, 0026, 0027). Reflective Pareto evolution, universal OTLP/CVE
SRE triggers (`shipwright sre`), and live Level 5 Autonomy scorecards close the loop from
production telemetry back into permanent regression coverage (0025, 0026, 0027).

**v6.0 Beyond-the-Frontier & Formally Verified Safeguards (0028 to 0030).** Optional Anthropic
Rattle/AnTT verification runs alongside live Z3 proofs
(0028). Five grounded v6.0 pillars add cross-lineage MGM scaffold evolution, pure TypeScript AST +
live Z3 spec synthesis, loopback HTTP production twins, RefineAct runtime action guards with
SHA-256 browser proof, Dim-Factory 30-second Human Decision Briefs, and grounded 4-agent SAGE
self-play (0029). Seven formally verified safeguards ported from `sethdford/ai-research` close
vacuous proofs & contract weakening (SpecGuard), shallow security patches (PatchGuard 10-CVE Z3),
undisclosed behavioral diff decisions (DecisionDiff), cascading proof invalidation (JADE-1 Claim
DAG), correlated LLM peer juries (BFT-SpecGuard asymmetric deterministic veto), flat verification
spend (Kill-First BOED), and multiple-testing/backlog instability (BH-FDR calibration, automatic
spec-gaming slashing, and `μ > λ` queue stability) (0030).

**v7 to v9: proof-carrying changes (0031 to 0034).** Markdown requirements compile to Z3 specs, every
requirement must trace to evidence, and an 8-gate merge kernel under 250 lines records whether a
change could merge without review (0031). v8 adds spec faithfulness probes, a boundary stack and
multi-PR campaigns (0033); v9 adds fuzzing, harness overhead pruning and synthesized guards (0034).

**v10 to v12: monitored agents and an assurance gate (0035 to 0037).** A tool-call monitor guards the
MCP server and a semantic check catches worker patches that merge cleanly but break each other
(0035). Verifiers are themselves audited, and tournament attempts share what they learned (0036).
A fail-closed gate before every PR checks for spec satisficing, information-flow violations and
autonomy limits (0037).

**v13 to v15: verifying the verifiers (0038 to 0040).** Specs are probed for vacuity and locked
before work starts, and faults are injected into live gates to prove that they fire (0038). Core
invariants are proved in Lean 4 and checked again by small Rust programs, down to compiled binaries
and a `seccomp-bpf` sandbox (0039). v15 feeds compiled Lean proofs to the Rust checker and binds the
results into one receipt (0040). These run as commands, not as pipeline stages. Every receipt is
sealed with a key that the verifier already trusts (0044). A check that was given nothing to check says
so and does not pass (0045). The safety rules that production calls live in one file, and the Lean and Z3
proofs are generated from it (0046). The pipeline's `merge` stage follows the proved auto-merge rule (0047).
`pr merge` merges only what that stage allowed (0063).

**Learning from runs (0048).** A lesson is kept only when an edit made a failed check pass, and one run in
five goes without lessons so that their effect can be measured. They survive the GitHub machine they were learned
on (0096).

**A thin build (0098).** One agent session can do the whole build, and every check stands outside it. The public
benchmark (0093) can add one stage at a time to it, to show which ones earn their cost.
What its agents did is kept privately and published as numbers, and a verifier that learns from graded changes has to
win on repositories it never saw before it may decide anything (0099). Commands that give odds or advice count what
earlier runs did, and a cheaper model needs a trial (0103).

**Changes that meet each other (0049).** When the base moves and a pull request conflicts with it, the steward
(0017) resolves the conflict through the patch handoff (0011), and a person merges the result (0047).

**What one run may spend (0050).** The team plan sets a budget for each run. A run that has spent it waits for a
person before its next agent stage.

**Issues too big for one pull request (0064).** Where a person allows it, the issue becomes small ones that run one
after the other and share one budget. Each is merged, or waits, under the same rule as any other (0047).

**Repositories that nobody knows yet (0100).** Shipwright runs a repository's own commands in a clean copy and tells
agents only what worked. A fact is held back as soon as a file under it changes. The rules that the repository keeps
are found with their evidence, and hold once a person merged them (0101). Practice on merged changes is a tool for
people until a comparison shows that it helps (0102).

## Format

    # NNNN. Title

    Status: proposed | accepted | superseded by NNNN | deprecated · Date: YYYY-MM-DD

    ## Context
    ## Decision
    ## Consequences

Keep the Decision section self-contained: it is the part the governance brief quotes.
