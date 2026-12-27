/**
 * Pure dynamic team planner (F1: no I/O).
 * Selects agent topology, roles, Pareto-tiered models, and tool allowlists from work scope,
 * risk labels, and historical difficulty tier (Anthropic Planner/Generator/Evaluator + Uber
 * subagent model tiering + Stripe bounded deterministic rails).
 */

export const WORK_TIERS = ["xs", "s", "m", "l", "xl"] as const;
export type WorkTier = (typeof WORK_TIERS)[number];

export type TeamTopology =
  "solo" | "builder-evaluator" | "planner-builder-evaluator" | "specialist-squad" | "tournament";

export type AgentRoleName =
  "planner" | "architect" | "builder" | "security-specialist" | "test-specialist" | "evaluator";

type RoleEffort = "low" | "medium" | "high";

export interface TeamRoleSpec {
  readonly role: AgentRoleName;
  readonly model: string;
  readonly effort: RoleEffort;
  readonly maxTurns: number;
  readonly allowedTools: readonly string[];
  readonly responsibility: string;
}

/** What the router chose for the whole run. */
export interface RouteChoice {
  readonly tier: WorkTier;
  readonly attempts: number;
  readonly budgetUsd: number;
  /** Only the team's size is the router's; a model that the template names still comes first. */
  readonly sizeOnly?: boolean;
}

export interface TeamPlanInput {
  readonly tier?: WorkTier;
  readonly complexity: number;
  readonly labels: readonly string[];
  readonly requestedAgents: number;
  readonly modelOverride?: string;
  readonly effortOverride?: string;
  readonly routeAttempts?: number;
  readonly budgetUsd?: number;
}

export interface TeamPlan {
  readonly tier: WorkTier;
  readonly topology: TeamTopology;
  readonly attempts: number;
  readonly budgetUsd: number;
  readonly roles: readonly TeamRoleSpec[];
  readonly rationale: string;
}

const READ_ONLY_TOOLS = ["Read", "Glob", "Grep"] as const;
const BUILD_TOOLS = ["Read", "Edit", "Write", "Glob", "Grep", "Bash"] as const;

/**
 * Turns for a plan or design agent: it reads before it writes. In a large project 15 was not enough, and
 * the run went on with neither. What it may spend is limited apart from this.
 */
export const PLANNING_MAX_TURNS = 30;

/**
 * Turns for a reviewer. It reads the diff and the files around it before it can give a verdict;
 * with 6, the review of #9225 ran out three times in one run and the run failed with no PR.
 */
export const REVIEW_MAX_TURNS = 15;

function hasAnyLabel(labels: readonly string[], re: RegExp): boolean {
  return labels.some((l) => re.test(l));
}

/**
 * The team that a person's labels, or a complexity given with the run, ask for. It does not size
 * the issue: the router does (ADR-0060, ADR-0069). `complexity:simple` and its like are such a
 * size, written by `shipwright triage label`, so they never raise the budget here.
 */
export function inferTierFromComplexity(complexity: number, all: readonly string[]): WorkTier {
  const trivial = all.some((l) => /^complexity\s*[/:]\s*trivial$/i.test(l));
  const labels = all.filter((l) => !/^complexity\s*[/:]/i.test(l));
  if (trivial) return "xs";
  if (hasAnyLabel(labels, /typo|trivial|docs|documentation/i)) return "xs";
  if (hasAnyLabel(labels, /epic|architecture|migration|rewrite/i) || complexity >= 9) return "xl";
  if (hasAnyLabel(labels, /security|auth|crypto|breaking|complex/i) || complexity >= 7) return "l";
  if (complexity >= 4) return "m";
  if (complexity >= 2) return "s";
  return "xs";
}

function selectTopology(tier: WorkTier, requestedAgents: number, attempts: number): TeamTopology {
  if (attempts > 1) return "tournament";
  if (tier === "l" || tier === "xl" || requestedAgents >= 3) return "specialist-squad";
  if (tier === "m" || requestedAgents === 2) return "planner-builder-evaluator";
  if (tier === "s") return "builder-evaluator";
  return "solo";
}

function normalizeEffort(raw: string | undefined, fallback: RoleEffort) {
  if (raw === "low" || raw === "medium" || raw === "high") return raw;
  return fallback;
}

function planningRoles(
  topology: TeamTopology,
  highModel: string,
  effort: RoleEffort,
): TeamRoleSpec[] {
  const out: TeamRoleSpec[] = [];
  if (topology !== "solo" && topology !== "builder-evaluator") {
    out.push({
      role: "planner",
      model: highModel,
      effort,
      maxTurns: PLANNING_MAX_TURNS,
      allowedTools: READ_ONLY_TOOLS,
      responsibility: "Expand issue into scoped deliverables, checklist, and acceptance criteria",
    });
  }
  if (topology === "specialist-squad" || topology === "tournament") {
    out.push({
      role: "architect",
      model: highModel,
      effort,
      maxTurns: PLANNING_MAX_TURNS,
      allowedTools: READ_ONLY_TOOLS,
      responsibility: "Define module boundaries, interfaces, invariants, and blast-radius limits",
    });
  }
  return out;
}

function qualityRoles(
  topology: TeamTopology,
  labels: readonly string[],
  highModel: string,
  fastModel: string,
  effortOverride?: string,
): TeamRoleSpec[] {
  const out: TeamRoleSpec[] = [];
  const isSecurity = hasAnyLabel(labels, /security|auth|crypto|cve|permission/i);
  if (isSecurity || topology === "specialist-squad") {
    out.push({
      role: isSecurity ? "security-specialist" : "test-specialist",
      model: fastModel,
      effort: normalizeEffort(effortOverride, "medium"),
      maxTurns: REVIEW_MAX_TURNS,
      allowedTools: READ_ONLY_TOOLS,
      responsibility: isSecurity
        ? "Audit trust boundaries, injection vectors, credential isolation, and auth invariants"
        : "Verify edge cases, regression coverage, and acceptance test fidelity",
    });
  }
  if (topology !== "solo") {
    out.push({
      role: "evaluator",
      model: highModel,
      effort: normalizeEffort(effortOverride, "high"),
      maxTurns: REVIEW_MAX_TURNS,
      allowedTools: READ_ONLY_TOOLS,
      responsibility:
        "Independently critique diff against spec and acceptance contract (no self-grade)",
    });
  }
  return out;
}

function buildRoles(
  topology: TeamTopology,
  labels: readonly string[],
  modelOverride?: string,
  effortOverride?: string,
): TeamRoleSpec[] {
  const highModel = modelOverride || "opus";
  const fastModel = modelOverride || "sonnet";
  const builder: TeamRoleSpec = {
    role: "builder",
    model: topology === "solo" || topology === "builder-evaluator" ? fastModel : highModel,
    effort: normalizeEffort(effortOverride, topology === "solo" ? "medium" : "high"),
    maxTurns: topology === "solo" ? 15 : 30,
    allowedTools: BUILD_TOOLS,
    responsibility: "Implement scoped changes and tests inside isolated scratch workspace",
  };
  return [
    ...planningRoles(topology, highModel, normalizeEffort(effortOverride, "high")),
    builder,
    ...qualityRoles(topology, labels, highModel, fastModel, effortOverride),
  ];
}

const DEFAULT_BUDGET_BY_TIER: Readonly<Record<WorkTier, number>> = {
  xs: 2,
  s: 5,
  m: 12,
  l: 25,
  xl: 50,
};

/** Computes the right team topology, role assignments, and Pareto model tiering for a unit of work. */
export function planTeam(input: TeamPlanInput): TeamPlan {
  const tier = input.tier ?? inferTierFromComplexity(input.complexity, input.labels);
  const attempts = Math.max(1, input.routeAttempts ?? (tier === "xl" ? 2 : 1));
  const topology = selectTopology(tier, input.requestedAgents, attempts);
  const roles = buildRoles(topology, input.labels, input.modelOverride, input.effortOverride);
  const budgetUsd = input.budgetUsd ?? DEFAULT_BUDGET_BY_TIER[tier];
  const rationale = `tier=${tier} complexity=${input.complexity} -> ${topology} (${roles.length} roles, attempts=${attempts})`;
  return { tier, topology, attempts, budgetUsd, roles, rationale };
}

/**
 * A route that changes only who works on an issue that nobody sized (ADR-0060). The budget and the
 * number of attempts stay what they are without the router. `undefined` when a label, a complexity
 * or `--agents` already decides, and when the router says medium, which is the default.
 */
export function sizeOnlyRoute(tier: WorkTier, input: TeamPlanInput): RouteChoice | undefined {
  const usual = planTeam(input);
  if (usual.tier !== "m" || input.requestedAgents > 1 || tier === "m") return undefined;
  return { tier, attempts: usual.attempts, budgetUsd: usual.budgetUsd, sizeOnly: true };
}

export function renderTeamPlanMarkdown(plan: TeamPlan): string {
  const rows = plan.roles.map(
    (r) => `| ${r.role} | ${r.model} | ${r.effort} | ${r.maxTurns} | ${r.responsibility} |`,
  );
  return [
    "# Team Plan",
    "",
    `- **Tier:** ${plan.tier}`,
    `- **Topology:** ${plan.topology}`,
    `- **Build Attempts:** ${plan.attempts}`,
    `- **Budget Cap:** $${plan.budgetUsd.toFixed(2)}`,
    `- **Rationale:** ${plan.rationale}`,
    "",
    "| Role | Model | Effort | Max Turns | Responsibility |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}
