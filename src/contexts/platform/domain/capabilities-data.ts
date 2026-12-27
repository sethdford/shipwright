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
  ["delivery", "pipeline", "pipeline", "external-fenced", "Run the issue-to-PR pipeline"],
  ["delivery", "loop", "loop", "local-write", "Run bounded self-healing build/test agent loop"],
  ["delivery", "trust", "trust", "read-only", "Classify diff risk tier (T0-T3) & SLSA receipts", undefined, "shipwright_trust_tier"],
  ["delivery", "tournament", "tournament", "local-write", "Run parallel multi-agent patch competition & judge"],
  ["delivery", "worktree", "worktree", "local-write", "Manage isolated git worktrees for parallel runs"],
  // quality
  ["quality", "prove", "prove", "read-only", "Run live Z3 SMT-LIB2 & Rattle formal theorems"],
  ["quality", "redteam", "redteam", "read-only", "Scan diffs for exploit patterns & injection hazards", undefined, "shipwright_redteam_scan"],
  ["quality", "mutate", "mutate", "local-write", "Run diff-scoped mutation testing quality gate"],
  ["quality", "proof", "proof", "local-write", "Run app & browser visual verification proofs"],
  ["quality", "eval", "eval", "read-only", "Evaluate factory promotion gates & regressions"],
  ["quality", "bench", "bench", "local-write", "Run SWE-bench & private holdout benchmark arms"],
  // planning
  ["planning", "spec-check", "spec-check", "read-only", "Check specification completeness & criteria", undefined, "shipwright_spec_check"],
  ["planning", "decompose", "decompose", "local-write", "Split an issue that is too large into subtasks for the plan"],
  // governance
  ["governance", "brief", "governance", "local-write", "Hand agents the ADRs, policies, standards & lessons"],
  // intelligence
  ["intelligence", "route", "model-route", "read-only", "Select highest-ROI model for stage & complexity", undefined, "shipwright_model_route"],
  ["intelligence", "cross-review", "model-route", "read-only", "Select independent cross-family reviewer model", undefined, "shipwright_cross_family_review_plan"],
  ["intelligence", "evolve", "model-route", "local-write", "Run AlphaEvolve equivalence-proved selection", "evolve", "shipwright_algo_evolve"],
  ["intelligence", "cost", "cost", "read-only", "Inspect token spend, budgets & cost efficiency"],
  // learning
  ["learning", "memory-graph", "memory", "local-write", "Query & SHA-256-invalidate portable ExpGraph", "graph", "shipwright_exp_graph_query"],
  ["learning", "failure", "failure", "read-only", "Classify run logs into typed retry classes"],
  // observability
  ["observability", "status", "status", "read-only", "Show fleet status, active runs & health snapshot"],
  ["observability", "vitals", "vitals", "read-only", "Score pipeline momentum, convergence & budget"],
  ["observability", "dora", "dora", "read-only", "Compute 5 DORA metrics & DX Core 4 KPIs"],
  ["observability", "dashboard", "dashboard", "local-write", "Start Control Plane Studio WebSocket dashboard"],
  // orchestration
  ["orchestration", "daemon", "daemon", "external-fenced", "Run autonomous GitHub issue watcher & workers"],
  ["orchestration", "gates", "gates", "read-only", "Check fail-closed safety gates before dispatch"],
  ["orchestration", "breaker", "breaker", "read-only", "Inspect or control circuit breaker & pause state"],
  ["orchestration", "fleet", "fleet", "external-fenced", "Coordinate multi-repository worker fleets"],
  // integrations
  ["integrations", "mcp", "mcp-server", "read-only", "Serve 8 governed DDD tools over MCP JSON-RPC", undefined, "shipwright_capabilities_list"],
  ["integrations", "a2a", "a2a", "external-fenced", "Hand tasks to other agents over A2A, and build the ones they send"],
  ["integrations", "pr", "pr", "external-fenced", "Inspect, verify, and manage GitHub pull requests"],
  // teams
  ["teams", "session", "session", "local-write", "Launch interactive tmux agent team session"],
  // platform
  ["platform", "capabilities", "capabilities", "read-only", "List normalized DDD capabilities & MCP manifest"],
  ["platform", "demo", "demo", "read-only", "Run live checks of Shipwright itself, without an API key"],
  ["platform", "doctor", "doctor", "read-only", "Validate local runtime, git, bun, Z3 & gh"],
  ["platform", "env", "env", "local-write", "Hydrate deterministic cached repo environments"],
  ["platform", "init", "init", "local-write", "Initialize Shipwright config in a repository"],
  ["platform", "release", "release", "external-fenced", "Cut semantic releases, changelogs & versions"],
];
