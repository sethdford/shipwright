/**
 * Pure domain logic for `shipwright deploy` / GitHub Deployments (F1 — zero I/O).
 */

export type DeploymentState =
  "queued" | "pending" | "in_progress" | "success" | "failure" | "error" | "inactive";

export interface DeploymentRecord {
  readonly id: number;
  readonly ref: string;
  readonly environment: string;
  readonly description?: string;
  readonly created_at?: string;
}

export interface DeploymentStatusUpdate {
  readonly deployId: string;
  readonly state: DeploymentState;
  readonly environmentUrl?: string;
  readonly description: string;
}

const VALID_STATES = new Set<DeploymentState>([
  "queued",
  "pending",
  "in_progress",
  "success",
  "failure",
  "error",
  "inactive",
]);

export function isValidDeployState(state: string): state is DeploymentState {
  return VALID_STATES.has(state as DeploymentState);
}

/** Null when GitHub's answer is not a list. */
export function parseDeploymentList(raw: string): DeploymentRecord[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object")
      .map((x) => ({
        id: Number(x.id ?? 0),
        ref: String(x.ref ?? ""),
        environment: String(x.environment ?? "production"),
        ...(typeof x.description === "string" ? { description: x.description } : {}),
        ...(typeof x.created_at === "string" ? { created_at: x.created_at } : {}),
      }));
  } catch {
    return null;
  }
}

/** What runs now, and the older deployments that a rollback could go back to, newest first. */
export function rollbackCandidates(
  deployments: readonly DeploymentRecord[],
  environment: string,
): { readonly current?: DeploymentRecord; readonly older: readonly DeploymentRecord[] } {
  const [current, ...older] = deployments.filter((d) => d.environment === environment);
  return { ...(current ? { current } : {}), older: older.filter((d) => d.ref !== current?.ref) };
}

/** Did this deployment ever succeed? GitHub marks it `inactive` once a newer one replaces it. */
export function everSucceeded(statusesJson: string): boolean {
  try {
    const parsed = JSON.parse(statusesJson) as unknown;
    return (
      Array.isArray(parsed) &&
      parsed.some((s: { state?: unknown } | null) => s?.state === "success")
    );
  } catch {
    return false;
  }
}

export function formatDeploymentTable(deployments: readonly DeploymentRecord[]): string {
  if (deployments.length === 0) return "No deployments found.";
  const header = "ID\tENV\tREF\tDESCRIPTION";
  const rows = deployments.map(
    (d) => `${d.id}\t${d.environment}\t${d.ref}\t${d.description ?? ""}`,
  );
  return [header, ...rows].join("\n");
}
