/**
 * Pure domain logic for `shipwright tracker` (F1 — zero I/O).
 */

export type TrackerProvider = "linear" | "jira" | "github" | "none";

export interface TrackerConfig {
  readonly provider: TrackerProvider;
  readonly linear?: {
    readonly api_key?: string;
    readonly team_id?: string;
    readonly project_id?: string;
  };
  readonly jira?: {
    readonly base_url?: string;
    readonly email?: string;
    readonly api_token?: string;
    readonly project_key?: string;
  };
  readonly github?: {
    readonly repo?: string;
  };
}

export interface LegacyLinearConfig {
  readonly api_key?: string;
  readonly team_id?: string;
  readonly project_id?: string;
}

export const STAGE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  intake: "Fetching issue context, sizing complexity, and loading memory",
  plan: "Designing implementation plan and acceptance criteria",
  design: "Architecture review and file-level specification",
  build: "Writing production code with self-healing iteration",
  test: "Running unit, integration, and mutation test suites",
  review: "Adversarial code review and security audit",
  compound_quality: "Compound quality verification and coverage gates",
  pr: "Creating pull request with structured evidence",
  merge: "Checking merge policy and landing changes",
  deploy: "Deploying artifacts and updating GitHub deployment status",
  validate: "Verifying live health and post-deploy checks",
  monitor: "Tracking canary metrics and DORA telemetry",
};

export function parseTrackerConfig(
  raw: string | null,
  legacyLinearRaw?: string | null,
): TrackerConfig {
  let cfg: TrackerConfig = { provider: "none" };
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<TrackerConfig>;
      const provider = parsed.provider ?? "none";
      if (
        provider === "linear" ||
        provider === "jira" ||
        provider === "github" ||
        provider === "none"
      ) {
        cfg = { ...parsed, provider };
      }
    } catch {
      return { provider: "none" };
    }
  }
  if (cfg.provider === "linear" && !cfg.linear?.api_key && legacyLinearRaw) {
    try {
      const legacy = JSON.parse(legacyLinearRaw) as LegacyLinearConfig;
      return {
        ...cfg,
        linear: {
          api_key: legacy.api_key ?? "",
          team_id: cfg.linear?.team_id || legacy.team_id || "",
          project_id: cfg.linear?.project_id || legacy.project_id || "",
        },
      };
    } catch {
      return cfg;
    }
  }
  return cfg;
}

export function isTrackerAvailable(cfg: TrackerConfig): boolean {
  if (cfg.provider === "linear") return Boolean(cfg.linear?.api_key);
  if (cfg.provider === "jira") {
    return Boolean(
      cfg.jira?.base_url && cfg.jira?.email && cfg.jira?.api_token && cfg.jira?.project_key,
    );
  }
  if (cfg.provider === "github") return true;
  return false;
}

export function getStageDescription(stage: string): string {
  return STAGE_DESCRIPTIONS[stage] ?? `Executing ${stage} stage`;
}

export function extractExternalIssueRef(body: string): {
  readonly linearId?: string;
  readonly jiraKey?: string;
} {
  const linearMatch = /\*\*Linear ID:\*\*\s*([^\s\n]+)/i.exec(body);
  const jiraMatch = /\*\*Jira:\*\*\s*([A-Z][A-Z0-9]+-\d+)/i.exec(body);
  return {
    ...(linearMatch?.[1] ? { linearId: linearMatch[1] } : {}),
    ...(jiraMatch?.[1] ? { jiraKey: jiraMatch[1] } : {}),
  };
}
