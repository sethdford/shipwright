/** Pure domain logic for `shipwright checks` (GitHub Checks API integration). */

export interface RepoSlug {
  readonly owner: string;
  readonly repo: string;
}

export interface CheckRunSummary {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly started_at: string | null;
  readonly completed_at: string | null;
}

export interface CheckAnnotation {
  readonly path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly annotation_level: "notice" | "warning" | "failure";
  readonly message: string;
  readonly title?: string;
}

export type ChecksCommand =
  | { readonly kind: "help" }
  | { readonly kind: "list"; readonly sha: string }
  | {
      readonly kind: "create";
      readonly sha: string;
      readonly name: string;
      readonly status: string;
      readonly detailsUrl: string;
    }
  | {
      readonly kind: "update";
      readonly runId: string;
      readonly status: string;
      readonly conclusion: string;
      readonly title: string;
      readonly summary: string;
      readonly text: string;
    }
  | { readonly kind: "annotate"; readonly runId: string; readonly annotationsJson: string }
  | {
      readonly kind: "complete";
      readonly runId: string;
      readonly conclusion: string;
      readonly summary: string;
    }
  | { readonly kind: "pipeline-start"; readonly sha: string; readonly stagesJson: string }
  | {
      readonly kind: "stage-update";
      readonly stageName: string;
      readonly status: string;
      readonly conclusion: string;
      readonly summary: string;
    }
  | { readonly kind: "available"; readonly owner: string; readonly repo: string }
  | { readonly kind: "unknown"; readonly subcommand: string };

export const MAX_ANNOTATIONS_PER_BATCH = 50;

export function isNoGithubEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.NO_GITHUB === "true" || env.NO_GITHUB === "1";
}

export function parseGithubRepoUrl(remoteUrl: string): RepoSlug | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;
  const cleaned = trimmed
    .replace(/^(https?:\/\/github\.com\/|git@github\.com:)/, "")
    .replace(/\.git$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!owner || !repo) return null;
  return { owner, repo };
}

export function buildCreateCheckRunPayload(
  headSha: string,
  name: string,
  status: string,
  startedAt: string,
  detailsUrl = "",
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    head_sha: headSha,
    name,
    status,
    started_at: startedAt,
  };
  if (detailsUrl) body.details_url = detailsUrl;
  return body;
}

export function buildUpdateCheckRunPayload(
  status: string,
  completedAt: string,
  conclusion = "",
  outputTitle = "",
  outputSummary = "",
  outputText = "",
): Record<string, unknown> {
  const body: Record<string, unknown> = { status };
  if (conclusion) {
    body.conclusion = conclusion;
    body.completed_at = completedAt;
  }
  if (outputTitle) {
    const output: Record<string, unknown> = {
      title: outputTitle,
      summary: outputSummary || "No summary",
    };
    if (outputText) output.text = outputText;
    body.output = output;
  }
  return body;
}

export function batchAnnotations<T>(
  annotations: readonly T[],
  batchSize = MAX_ANNOTATIONS_PER_BATCH,
): T[][] {
  const size = Math.max(1, batchSize);
  const batches: T[][] = [];
  for (let i = 0; i < annotations.length; i += size) {
    batches.push(annotations.slice(i, i + size));
  }
  return batches;
}

export function buildAnnotationsPayload(
  annotations: readonly CheckAnnotation[],
): Record<string, unknown> {
  return {
    output: {
      title: "Shipwright Annotations",
      summary: "Pipeline analysis annotations",
      annotations,
    },
  };
}

export function parseCheckRunId(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { id?: unknown };
    if (parsed && (typeof parsed.id === "number" || typeof parsed.id === "string")) {
      const s = String(parsed.id).trim();
      return s && s !== "null" ? s : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseCheckRunsResponse(raw: string): CheckRunSummary[] {
  try {
    const parsed = JSON.parse(raw) as { check_runs?: unknown };
    if (!parsed || !Array.isArray(parsed.check_runs)) return [];
    return parsed.check_runs
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((r) => ({
        id: typeof r.id === "number" ? r.id : Number(r.id ?? 0),
        name: typeof r.name === "string" ? r.name : "",
        status: typeof r.status === "string" ? r.status : "",
        conclusion: typeof r.conclusion === "string" ? r.conclusion : null,
        started_at: typeof r.started_at === "string" ? r.started_at : null,
        completed_at: typeof r.completed_at === "string" ? r.completed_at : null,
      }));
  } catch {
    return [];
  }
}

function parseMutationChecksArgs(sub: string, rest: readonly string[]): ChecksCommand {
  if (sub === "update") {
    return {
      kind: "update",
      runId: rest[0] ?? "",
      status: rest[1] ?? "",
      conclusion: rest[2] ?? "",
      title: rest[3] ?? "",
      summary: rest[4] ?? "",
      text: rest[5] ?? "",
    };
  }
  if (sub === "annotate") {
    return { kind: "annotate", runId: rest[0] ?? "", annotationsJson: rest[1] ?? "" };
  }
  if (sub === "complete") {
    return {
      kind: "complete",
      runId: rest[0] ?? "",
      conclusion: rest[1] || "success",
      summary: rest[2] ?? "",
    };
  }
  if (sub === "pipeline-start") {
    return { kind: "pipeline-start", sha: rest[0] ?? "", stagesJson: rest[1] ?? "" };
  }
  return {
    kind: "stage-update",
    stageName: rest[0] ?? "",
    status: rest[1] ?? "",
    conclusion: rest[2] ?? "",
    summary: rest[3] ?? "",
  };
}

export function parseChecksArgs(argv: readonly string[]): ChecksCommand {
  const [sub, ...rest] = argv;
  if (!sub || sub === "help" || sub === "--help" || sub === "-h") return { kind: "help" };
  if (sub === "list") return { kind: "list", sha: rest[0] || "HEAD" };
  if (sub === "available") return { kind: "available", owner: rest[0] ?? "", repo: rest[1] ?? "" };
  if (sub === "create") {
    return {
      kind: "create",
      sha: rest[0] ?? "",
      name: rest[1] ?? "",
      status: rest[2] || "in_progress",
      detailsUrl: rest[3] ?? "",
    };
  }
  if (
    sub === "update" ||
    sub === "annotate" ||
    sub === "complete" ||
    sub === "pipeline-start" ||
    sub === "stage-update"
  ) {
    return parseMutationChecksArgs(sub, rest);
  }
  return { kind: "unknown", subcommand: sub };
}

export function renderCheckRunsTable(runs: readonly CheckRunSummary[]): string {
  if (runs.length === 0) return "▸ No check runs found";
  const rows = runs.map((r) => `  ${r.name}\t${r.status}\t${r.conclusion ?? "-"}`);
  return ["", `Check Runs (${runs.length})`, "", ...rows, ""].join("\n");
}

export function renderChecksHelp(version: string): string {
  return [
    "",
    "shipwright github-checks — Native GitHub Checks API Integration",
    "",
    "USAGE",
    "  shipwright checks <command> [options]",
    "",
    "COMMANDS",
    "  list <sha>                 List check runs for a commit",
    "  create <sha> <name>        Create a new check run",
    "  update <id> <status>       Update a check run status/conclusion",
    "  annotate <id> <json>       Add annotations to a check run (batches of 50)",
    "  complete <id> [conclusion] Mark a check run completed",
    "  pipeline-start <sha> <json> Create queued runs for pipeline stages",
    "  stage-update <stage> <st>  Update a stored pipeline stage check run",
    "  available [owner] [repo]   Check GitHub Checks API availability",
    "  help                       Show this help",
    "",
    `Version ${version}`,
  ].join("\n");
}
