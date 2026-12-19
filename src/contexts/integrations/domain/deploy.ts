/**
 * Pure domain logic for `shipwright deploy` / GitHub Deployments (F1 — zero I/O).
 */

export type DeploymentState =
  | "queued"
  | "pending"
  | "in_progress"
  | "success"
  | "failure"
  | "error"
  | "inactive";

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

export function parseDeploymentList(raw: string): DeploymentRecord[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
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
    return [];
  }
}

export function selectRollbackTarget(
  deployments: readonly DeploymentRecord[],
  environment: string,
): { readonly current: DeploymentRecord; readonly target: DeploymentRecord } | null {
  const matching = deployments.filter((d) => d.environment === environment);
  const current = matching[0];
  const target = matching[1];
  if (!current || !target) return null;
  return { current, target };
}

export function formatDeploymentTable(deployments: readonly DeploymentRecord[]): string {
  if (deployments.length === 0) return "No deployments found.";
  const header = "ID\tENV\tREF\tDESCRIPTION";
  const rows = deployments.map(
    (d) => `${d.id}\t${d.environment}\t${d.ref}\t${d.description ?? ""}`,
  );
  return [header, ...rows].join("\n");
}
