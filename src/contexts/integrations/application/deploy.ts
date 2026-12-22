/**
 * Port of `scripts/sw-github-deploy.sh` (F2/F10 — read-only gh queries + local artifacts;
 * all GitHub write mutations go through GithubWriter with FenceToken + IdempotencyKey).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type DeploymentRecord,
  everSucceeded,
  formatDeploymentTable,
  isValidDeployState,
  parseDeploymentList,
  rollbackCandidates,
} from "../domain/deploy";
import { parseGitRemoteSlug } from "../domain/github-query";

export interface DeployIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright deploy — GitHub Deployments inspection, rollback planning & ledger",
  "",
  "USAGE",
  "  shipwright deploy <list|latest|status|plan-rollback|record|help> [args]",
].join("\n");

function isNoGithub(ws: WorkspaceStore): boolean {
  return ws.env.NO_GITHUB === "true" || ws.env.NO_GITHUB === "1";
}

async function resolveOwnerRepo(
  args: readonly string[],
  ws: WorkspaceStore,
): Promise<{ owner: string; repo: string } | null> {
  if (args[1] && args[2] && !args[1].startsWith("-")) {
    return { owner: args[1], repo: args[2] };
  }
  const r = await ws.run(["git", "remote", "get-url", "origin"], { cwd: ws.cwd });
  return r.exitCode === 0 ? parseGitRemoteSlug(r.stdout) : null;
}

async function fetchDeployments(
  owner: string,
  repo: string,
  envFilter: string,
  ws: WorkspaceStore,
): Promise<DeploymentRecord[] | null> {
  const query = envFilter ? `?environment=${encodeURIComponent(envFilter)}` : "";
  const r = await ws.run(["gh", "api", `repos/${owner}/${repo}/deployments${query}`]);
  return r.exitCode === 0 ? parseDeploymentList(r.stdout) : null;
}

async function handleRecord(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DeployIO,
): Promise<number> {
  const [, deployId, envName, ref, state = ""] = args;
  if (!deployId || !envName || !ref || !isValidDeployState(state)) {
    io.err("Usage: shipwright deploy record <deploy-id> <environment> <ref> <state>");
    return 1;
  }
  const artifactDir = ws.env.ARTIFACTS_DIR ?? `${ws.cwd}/.claude/pipeline-artifacts`;
  const record = {
    deploy_id: deployId,
    environment: envName,
    ref,
    state,
    started_at: new Date().toISOString(),
  };
  await ws.writeText(`${artifactDir}/deployment.json`, `${JSON.stringify(record, null, 2)}\n`);
  io.out(JSON.stringify(record));
  return 0;
}

/** Goes back to the newest older deployment that worked: one that failed is no way back. */
async function planRollback(
  slug: { readonly owner: string; readonly repo: string },
  list: readonly DeploymentRecord[],
  environment: string,
  ws: WorkspaceStore,
  io: DeployIO,
): Promise<number> {
  const { current, older } = rollbackCandidates(list, environment);
  for (const target of older.slice(0, 10)) {
    const path = `repos/${slug.owner}/${slug.repo}/deployments/${target.id}/statuses`;
    const r = await ws.run(["gh", "api", path]);
    if (r.exitCode === 0 && everSucceeded(r.stdout)) {
      io.out(JSON.stringify({ action: "rollback", current, target }));
      return 0;
    }
  }
  io.out("{}");
  io.err(`deploy plan-rollback: no older deployment to ${environment} is known to have worked`);
  return 0;
}

async function handleQuerySub(
  sub: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: DeployIO,
): Promise<number> {
  if (isNoGithub(ws)) {
    io.err(`deploy ${sub}: NO_GITHUB is set, so GitHub was not asked`);
    return 1;
  }
  const slug = await resolveOwnerRepo(args, ws);
  if (!slug) {
    io.err(`deploy ${sub}: no repository given and the origin remote is not on GitHub`);
    return 1;
  }
  const envFilter = args[3] ?? "";
  const list = await fetchDeployments(slug.owner, slug.repo, envFilter, ws);
  if (!list) {
    io.err(`deploy ${sub}: GitHub did not answer for ${slug.owner}/${slug.repo}`);
    return 1;
  }
  if (sub === "list") {
    io.out(args.includes("--table") ? formatDeploymentTable(list) : JSON.stringify(list));
    return 0;
  }
  if (sub === "latest") {
    io.out(JSON.stringify(list[0] ?? {}));
    return 0;
  }
  return planRollback(slug, list, envFilter || "production", ws, io);
}

export async function runDeploy(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DeployIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "status") {
    const artifactDir = ws.env.ARTIFACTS_DIR ?? `${ws.cwd}/.claude/pipeline-artifacts`;
    const raw = await ws.readText(`${artifactDir}/deployment.json`);
    io.out(raw?.trim() ? raw.trim() : '{"status":"none"}');
    return 0;
  }
  if (sub === "record") return handleRecord(args, ws, io);
  if (sub === "list" || sub === "latest" || sub === "plan-rollback") {
    return handleQuerySub(sub, args, ws, io);
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
