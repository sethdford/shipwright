/**
 * Pure agent recruitment role catalog, matching, and team composition domain (F1).
 */

export interface RoleDefinition {
  readonly id: string;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly costUsd: number;
  readonly origin: "builtin" | "manual";
}

export const BUILTIN_ROLES: readonly RoleDefinition[] = [
  {
    id: "architect",
    description: "System design & architecture",
    keywords: ["architect", "design", "rfc", "schema"],
    costUsd: 1.5,
    origin: "builtin",
  },
  {
    id: "builder",
    description: "Feature & code implementation",
    keywords: ["build", "implement", "feature", "code", "fix"],
    costUsd: 1.2,
    origin: "builtin",
  },
  {
    id: "reviewer",
    description: "Code review & quality critique",
    keywords: ["review", "audit", "pr", "diff"],
    costUsd: 0.8,
    origin: "builtin",
  },
  {
    id: "security-auditor",
    description: "Security & vulnerability analysis",
    keywords: ["security", "vuln", "auth", "secret", "cve"],
    costUsd: 1.4,
    origin: "builtin",
  },
  {
    id: "tester",
    description: "Unit, integration & E2E testing",
    keywords: ["test", "spec", "coverage", "qa", "parity"],
    costUsd: 0.9,
    origin: "builtin",
  },
  {
    id: "optimizer",
    description: "Performance & cost tuning",
    keywords: ["perf", "latency", "optimize", "memory", "cache"],
    costUsd: 1.1,
    origin: "builtin",
  },
  {
    id: "devops",
    description: "CI/CD, containers & infra",
    keywords: ["ci", "docker", "deploy", "workflow", "infra"],
    costUsd: 1.0,
    origin: "builtin",
  },
  {
    id: "researcher",
    description: "Deep technical investigation",
    keywords: ["research", "explore", "investigate", "compare"],
    costUsd: 0.9,
    origin: "builtin",
  },
  {
    id: "migrator",
    description: "Language & schema migrations",
    keywords: ["migrate", "port", "refactor", "upgrade"],
    costUsd: 1.3,
    origin: "builtin",
  },
  {
    id: "docs-writer",
    description: "Documentation & API guides",
    keywords: ["docs", "readme", "guide", "adr", "changelog"],
    costUsd: 0.6,
    origin: "builtin",
  },
];

export function matchRole(
  task: string,
  roles: readonly RoleDefinition[] = BUILTIN_ROLES,
): { readonly role: RoleDefinition; readonly confidence: number; readonly method: string } {
  const lower = task.toLowerCase();
  let best = roles.find((r) => r.id === "builder") ?? roles[0] ?? BUILTIN_ROLES[0];
  if (!best) throw new Error("No recruitment roles configured");
  let bestScore = 0;
  for (const r of roles) {
    let score = 0;
    for (const kw of r.keywords) {
      if (lower.includes(kw)) score += 2;
    }
    if (lower.includes(r.id)) score += 3;
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return {
    role: best,
    confidence: bestScore > 0 ? Math.min(0.95, 0.65 + bestScore * 0.08) : 0.6,
    method: bestScore > 0 ? "keyword-heuristic" : "default-fallback",
  };
}

export function composeTeam(
  task: string,
  roles: readonly RoleDefinition[] = BUILTIN_ROLES,
): { readonly members: readonly RoleDefinition[]; readonly estimatedCostUsd: number } {
  const lower = task.toLowerCase();
  const primary = matchRole(task, roles).role;
  const members: RoleDefinition[] = [primary];
  const addById = (id: string) => {
    const found = roles.find((r) => r.id === id);
    if (found && !members.some((m) => m.id === id)) members.push(found);
  };
  addById("builder");
  addById("tester");
  if (lower.includes("security") || lower.includes("auth") || lower.includes("vuln")) {
    addById("security-auditor");
  }
  const estimatedCostUsd = Number(members.reduce((sum, m) => sum + m.costUsd, 0).toFixed(2));
  return { members, estimatedCostUsd };
}
