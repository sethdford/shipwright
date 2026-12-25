/**
 * Compact DDD Capability Catalog data (F1 pure domain, <= 300 LOC).
 * Tuple format: [domain, verb, command, sideEffects, summary, subcommand?, mcpTool?]
 */

export const BOUNDED_CONTEXTS = [
  "delivery",
  "quality",
  "planning",
  "governance",
  "intelligence",
  "learning",
  "observability",
  "orchestration",
  "integrations",
  "teams",
  "platform",
] as const;

export type BoundedContext = (typeof BOUNDED_CONTEXTS)[number];
export type SideEffectClass = "read-only" | "local-write" | "external-fenced";

export type CapabilityRow = readonly [
  domain: BoundedContext,
  verb: string,
  command: string,
  sideEffects: SideEffectClass,
  summary: string,
  subcommand?: string,
  mcpTool?: string,
];

// biome-ignore format: compact tabular capability rows keep the catalog scannable and under F7 limit
export const CAPABILITY_ROWS: readonly CapabilityRow[] = [
  // delivery
  ["delivery", "pipeline", "pipeline", "external-fenced", "Run full 17-stage issue-to-PR pipeline"],
  ["delivery", "loop", "loop", "local-write", "Run bounded self-healing build/test agent loop"],
  ["delivery", "steward", "steward", "external-fenced", "Watch PR checks, fix CI, answer reviews, merge"],
  ["delivery", "trust", "trust", "read-only", "Classify diff risk tier (T0-T3) & SLSA receipts", undefined, "shipwright_trust_tier"],
  ["delivery", "campaign", "campaign", "read-only", "Plan conflict-free multi-PR SWE-EVO release waves", undefined, "shipwright_campaign_plan"],
  ["delivery", "canary", "canary", "read-only", "Evaluate progressive canary SLOs & rollback trigger", undefined, "shipwright_canary_evaluate"],
  ["delivery", "tournament", "tournament", "local-write", "Run parallel multi-agent patch competition & judge"],
  ["delivery", "twin", "twin", "local-write", "Test candidate patches in ephemeral production twin"],
  ["delivery", "shadow", "shadow", "read-only", "Replay shadow traffic & detect schema/latency drift"],
  ["delivery", "merge-train", "merge-train", "read-only", "Batch non-overlapping PRs into merge waves"],
  ["delivery", "worktree", "worktree", "local-write", "Manage isolated git worktrees for parallel runs"],
  ["delivery", "migrate", "migrate", "local-write", "Verify that a migration file is safe to run without downtime", undefined, "shipwright_migrate_verify"],
  // quality
  ["quality", "pcc", "pcc", "read-only", "Verify 8-gate Proof-Carrying Change merge bundle", undefined, "shipwright_pcc_verify"],
  ["quality", "prove", "prove", "read-only", "Run live Z3 SMT-LIB2 & Rattle formal theorems"],
  ["quality", "fuzz", "fuzz", "local-write", "Find inputs that crash a function or change its answers", undefined, "shipwright_fuzz_selftest"],
  ["quality", "satisfix", "satisfix", "read-only", "Detect agent test-cheating, stubs & shortcuts", undefined, "shipwright_satisfix_audit"],
  ["quality", "redteam", "redteam", "read-only", "Scan diffs for exploit patterns & injection hazards", undefined, "shipwright_redteam_scan"],
  ["quality", "mutate", "mutate", "local-write", "Run diff-scoped mutation testing quality gate"],
  ["quality", "verify", "verify", "read-only", "Verify diffs against acceptance rubrics & holdouts"],
  ["quality", "proof", "proof", "local-write", "Run app & browser visual verification proofs"],
  ["quality", "eval", "eval", "read-only", "Evaluate factory promotion gates & regressions"],
  ["quality", "bench", "bench", "local-write", "Run SWE-bench & private holdout benchmark arms"],
  ["quality", "data", "data", "local-write", "Verify data schema evolution & Z3 proofs that no personal data leaks", undefined, "shipwright_data_verify"],
  ["quality", "supply-chain", "supply-chain", "read-only", "Verify SBOM/lockfile, ELF64, hermetic sandbox & sealed receipt", undefined, "shipwright_supply_chain_verify"],
  // planning
  ["planning", "spec-check", "spec-check", "read-only", "Check specification completeness & criteria", undefined, "shipwright_spec_check"],
  ["planning", "spec-clarity", "spec", "read-only", "Score issue ambiguity entropy & clarifying Qs", "clarity", "shipwright_spec_clarity"],
  ["planning", "spec-faithfulness", "spec", "read-only", "Run 4-bucket Verus-SpecGym faithfulness probes", "faithfulness", "shipwright_spec_faithfulness"],
  ["planning", "spec-diff", "spec", "read-only", "Prove via Z3 that spec edits preserve invariants", "diff"],
  ["planning", "decompose", "decompose", "local-write", "Split an issue that is too large into subtasks for the plan"],
  ["planning", "triage", "triage", "read-only", "Size, label, and prioritize incoming work"],
  ["planning", "lead", "lead", "read-only", "Keep living architecture specs synced with diffs"],
  // governance
  ["governance", "guard", "guard", "local-write", "Synthesize & Z3-prove bypass-free TS runtime guards", "synthesize", "shipwright_guard_synthesize"],
  ["governance", "boundary", "boundary", "read-only", "Verify 5-layer PASAC sandbox containment & scope", "verify", "shipwright_boundary_check"],
  ["governance", "exception", "exception", "read-only", "Triage changed paths for zero-human vs review", undefined, "shipwright_exception_triage"],
  ["governance", "immune", "immune", "local-write", "Generate deterministic regressions from incidents"],
  ["governance", "iac", "iac", "read-only", "Verify Terraform/K8s security policies & FinOps sizing in Z3", undefined, "shipwright_iac_audit"],
  ["governance", "comply", "comply", "read-only", "Enforce ML release gate & seal SOC2/ISO/HIPAA evidence", undefined, "shipwright_comply_gate"],
  // intelligence
  ["intelligence", "route", "model-route", "read-only", "Select highest-ROI model for stage & complexity", undefined, "shipwright_model_route"],
  ["intelligence", "cross-review", "model-route", "read-only", "Select independent cross-family reviewer model", undefined, "shipwright_cross_family_review_plan"],
  ["intelligence", "evolve", "model-route", "local-write", "Run AlphaEvolve equivalence-proved selection", "evolve", "shipwright_algo_evolve"],
  ["intelligence", "harness", "harness", "local-write", "Audit HarnessTax token/latency overhead & prune", "audit", "shipwright_harness_audit"],
  ["intelligence", "cost", "cost", "read-only", "Inspect token spend, budgets & cost efficiency"],
  ["intelligence", "escalate", "escalate", "read-only", "Compute Dim-Factory autonomy escalation tier"],
  // learning
  ["learning", "memory-graph", "memory", "local-write", "Query & SHA-256-invalidate portable ExpGraph", "graph", "shipwright_exp_graph_query"],
  ["learning", "failure", "failure", "read-only", "Classify run logs into typed retry classes"],
  ["learning", "evolve-harness", "evolve-harness", "local-write", "Run Pareto + BH-FDR scaffold & prompt evolution"],
  ["learning", "self-play", "self-play", "local-write", "Run SAGE self-play difficulty curriculum"],
  // observability
  ["observability", "status", "status", "read-only", "Show fleet status, active runs & health snapshot"],
  ["observability", "vitals", "vitals", "read-only", "Score pipeline momentum, convergence & budget"],
  ["observability", "dora", "dora", "read-only", "Compute 5 DORA metrics & DX Core 4 KPIs"],
  ["observability", "roi", "roi", "read-only", "Compute per-model cost/PR, yield & autonomy ROI"],
  ["observability", "blame", "trace", "local-write", "Run counterfactual multi-agent blame & ToM-SWE", "blame", "shipwright_counterfactual_blame"],
  ["observability", "dashboard", "dashboard", "local-write", "Start Control Plane Studio WebSocket dashboard"],
  ["observability", "otel", "otel", "read-only", "Export Prometheus/OTLP metrics & holdouts"],
  // orchestration
  ["orchestration", "daemon", "daemon", "external-fenced", "Run autonomous GitHub issue watcher & workers"],
  ["orchestration", "gates", "gates", "read-only", "Check fail-closed safety gates before dispatch"],
  ["orchestration", "breaker", "breaker", "read-only", "Inspect or control circuit breaker & pause state"],
  ["orchestration", "fleet", "fleet", "external-fenced", "Coordinate multi-repository worker fleets"],
  ["orchestration", "sre", "sre", "local-write", "Convert production OTLP alerts into repair runs"],
  ["orchestration", "ops", "ops", "local-write", "Verify a planned production fix against its limits with Z3", undefined, "shipwright_ops_plan"],
  ["orchestration", "runtime", "runtime", "external-fenced", "Run Rust runtime-guard-rs attestation, drift detection & Z3 F10 rollback", undefined, "shipwright_runtime_attest"],
  ["orchestration", "compose", "compose", "read-only", "Prove multi-service Assume-Guarantee SLO, auth & retry-storm bounds via Z3", undefined, "shipwright_compose_verify"],
  // integrations
  ["integrations", "mcp", "mcp-server", "read-only", "Serve 36 governed DDD tools over MCP JSON-RPC", undefined, "shipwright_capabilities_list"],
  ["integrations", "a2a", "a2a", "external-fenced", "Hand tasks to other agents over A2A, and build the ones they send"],
  ["integrations", "mesh", "mesh", "read-only", "Verify Merkle multi-repo Fleet Proof Registry & Proof-Carrying A2A handoffs", undefined, "shipwright_mesh_verify"],
  ["integrations", "pr", "pr", "external-fenced", "Inspect, verify, and manage GitHub pull requests"],
  ["integrations", "ci", "ci", "local-write", "Generate & validate hardened GitHub workflows"],
  // teams
  ["teams", "plan-team", "recruit", "read-only", "Size complexity tier & compose agent topology", undefined, "shipwright_team_plan"],
  ["teams", "session", "session", "local-write", "Launch interactive tmux agent team session"],
  // platform
  ["platform", "capabilities", "capabilities", "read-only", "List normalized DDD capabilities & MCP manifest"],
  ["platform", "demo", "demo", "read-only", "Run 43-stage live zero-API-key proof showcase"],
  ["platform", "protocol", "protocol", "read-only", "Run k-step Z3 BMC, unbounded k-induction & Lean 4 protocol verifier", undefined, "shipwright_protocol_verify"],
  ["platform", "zk", "zk", "read-only", "Generate & verify ZK selective-disclosure & Rust 255-bit Pedersen/CDS circuit proofs", undefined, "shipwright_zk_prove"],
  ["platform", "enclave", "enclave", "read-only", "Verify RFC 6962 transparency logs & hardware enclave quotes (SEV-SNP/TDX/Nitro/TPM2)", undefined, "shipwright_enclave_verify"],
  ["platform", "chaos", "chaos", "read-only", "Run ddmin chaos fault injection & synthesize Z3 QF_LIA regression guards", undefined, "shipwright_chaos_synthesize"],
  ["platform", "autopilot", "autopilot", "external-fenced", "Execute closed-loop Proof-Carrying Autopilot with signed PQ receipt", undefined, "shipwright_autopilot_verify"],
  ["platform", "contract", "contract", "read-only", "Prove OpenAPI/JSON Schema/Protobuf Liskov wire compatibility via Z3", undefined, "shipwright_contract_verify"],
  ["platform", "doctor", "doctor", "read-only", "Validate local runtime, git, bun, Z3 & gh"],
  ["platform", "env", "env", "local-write", "Hydrate deterministic cached repo environments"],
  ["platform", "init", "init", "local-write", "Initialize Shipwright config in a repository"],
  ["platform", "release", "release", "external-fenced", "Cut semantic releases, changelogs & versions"],
];
