import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CORS_HEADERS } from "../middleware/constants.js";
import type { RunAction, runActions } from "../services/run-interventions.js";

type TreeSignalResult = Awaited<ReturnType<typeof runActions>>[number];

export interface InterventionsRouteDeps {
  home: string;
  daemonStatePath: string;
  readDaemonState: () => Record<string, unknown> | null;
  activeJob: (issueNum: number) => Record<string, unknown> | null;
  runBulkIntervention: (
    issues: number[],
    jobs: Array<Record<string, unknown> | null>,
    action: RunAction,
  ) => Promise<unknown>;
  runActions: (
    issues: number[],
    jobs: Array<Record<string, unknown> | null>,
    action: RunAction,
  ) => Promise<TreeSignalResult[]>;
  treeOk: (r: TreeSignalResult) => boolean;
  runEmergencyBrake: (state: Record<string, unknown> | null) => Promise<Record<string, unknown>>;
  startLocalDaemon: () => void;
  stopLocalDaemon: () => void;
  signalPid: (pid: unknown, signal: "SIGTERM") => void;
  auditActor: (req: Request) => string;
  appendAuditLog: (action: string, details: Record<string, unknown>) => void;
}

function jsonRes(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function findJobInfo(state: Record<string, unknown> | null, issueNum: number) {
  let pid: number | null = null;
  let worktreeBase: string | null = null;
  let runJob: Record<string, unknown> | null = null;
  const activeJobs = (state?.active_jobs as Array<Record<string, unknown>>) || [];
  for (const job of activeJobs) {
    if ((job.issue as number) === issueNum) {
      runJob = job;
      pid = (job.pid as number) || null;
      const wt = (job.worktree as string) || "";
      const repo = (job.repo as string) || "";
      if (wt && repo) worktreeBase = join(repo, wt);
      break;
    }
  }
  return { pid, worktreeBase, runJob };
}

function writeArtifactFlag(worktreeBase: string, filename: string, content: string): void {
  const dir = join(worktreeBase, ".claude", "pipeline-artifacts");
  mkdirSync(dir, { recursive: true });
  const tmpFile = join(dir, `${filename}.tmp`);
  writeFileSync(tmpFile, content, "utf-8");
  renameSync(tmpFile, join(dir, filename));
}

async function handleBulk(req: Request, deps: InterventionsRouteDeps): Promise<Response> {
  try {
    const { issues, action } = (await req.json()) as { issues: number[]; action: string };
    if (!Array.isArray(issues) || !action) return jsonRes({ error: "Missing issues array or action" }, 400);
    if (!["pause", "resume", "abort"].includes(action)) return jsonRes({ error: `Unknown action: ${action}` }, 400);
    const results = await deps.runBulkIntervention(issues, issues.map(deps.activeJob), action as RunAction);
    deps.appendAuditLog("intervention-bulk", { op: action, actor: deps.auditActor(req), results });
    return jsonRes({ results });
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

async function handleSingleIntervention(
  req: Request,
  pathname: string,
  deps: InterventionsRouteDeps,
): Promise<Response> {
  const parts = pathname.split("/");
  const issueNum = parseInt(parts[3]);
  const action = parts[4];
  if (!issueNum || !action) return jsonRes({ error: "Invalid intervention" }, 400);
  const { pid, worktreeBase, runJob } = findJobInfo(deps.readDaemonState(), issueNum);
  try {
    if (action === "pause" || action === "resume" || action === "abort") {
      const [r] = await deps.runActions([issueNum], [runJob], action);
      deps.appendAuditLog("intervention", { op: action, actor: deps.auditActor(req), issue: issueNum, ...r });
      return jsonRes({ ok: deps.treeOk(r), action, issue: issueNum, ...r });
    }
    if (action === "message") {
      const msg = ((await req.json()) as { message?: string }).message || "";
      if (worktreeBase && msg) writeArtifactFlag(worktreeBase, "human-message.txt", msg);
    } else if (action === "skip") {
      if (worktreeBase) writeArtifactFlag(worktreeBase, "skip-stage.txt", "skip");
    } else {
      return jsonRes({ error: "Unknown action" }, 400);
    }
    deps.appendAuditLog("intervention", { op: action, actor: deps.auditActor(req), issue: issueNum, pid });
    return jsonRes({ ok: true, action, issue: issueNum });
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

async function handleEmergencyBrake(req: Request, deps: InterventionsRouteDeps): Promise<Response> {
  try {
    const brake = await deps.runEmergencyBrake(deps.readDaemonState());
    deps.appendAuditLog("emergency-brake", { actor: deps.auditActor(req), ...brake });
    return jsonRes(brake);
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

function handleDaemonStart(req: Request, deps: InterventionsRouteDeps): Response {
  try {
    deps.startLocalDaemon();
    deps.appendAuditLog("daemon-control", { op: "start", actor: deps.auditActor(req) });
    return jsonRes({ ok: true, action: "started" });
  } catch (err) {
    return jsonRes({ ok: false, error: String(err) }, 500);
  }
}

function handleDaemonStop(req: Request, deps: InterventionsRouteDeps): Response {
  try {
    let pid = 0;
    try {
      if (existsSync(deps.daemonStatePath)) {
        pid = JSON.parse(readFileSync(deps.daemonStatePath, "utf-8")).pid || 0;
      }
    } catch { /* corrupt state file */ }
    if (pid > 0) {
      try { deps.signalPid(pid, "SIGTERM"); } catch { /* already exited */ }
    }
    try { deps.stopLocalDaemon(); } catch { /* already stopped */ }
    deps.appendAuditLog("daemon-control", { op: "stop", pid, actor: deps.auditActor(req) });
    return jsonRes({ ok: true, action: "stopped", pid });
  } catch (err) {
    return jsonRes({ ok: false, error: String(err) }, 500);
  }
}

function handleDaemonPause(req: Request, deps: InterventionsRouteDeps): Response {
  try {
    const dir = join(deps.home, ".shipwright");
    const flagPath = join(dir, "daemon-pause.flag");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const wasPaused = existsSync(flagPath);
    if (!wasPaused) {
      writeFileSync(flagPath, JSON.stringify({ paused: true, at: new Date().toISOString(), actor: deps.auditActor(req) }));
    }
    deps.appendAuditLog("daemon-control", { op: "pause", wasPaused, actor: deps.auditActor(req) });
    return jsonRes({ ok: true, action: "paused", wasPaused });
  } catch (err) {
    return jsonRes({ ok: false, error: String(err) }, 500);
  }
}

function handleDaemonResume(req: Request, deps: InterventionsRouteDeps): Response {
  try {
    const flagPath = join(deps.home, ".shipwright", "daemon-pause.flag");
    if (existsSync(flagPath)) unlinkSync(flagPath);
    deps.appendAuditLog("daemon-control", { op: "resume", actor: deps.auditActor(req) });
    return jsonRes({ ok: true, action: "resumed" });
  } catch (err) {
    return jsonRes({ ok: false, error: String(err) }, 500);
  }
}

export async function handleInterventionsAndDaemonRoute(
  req: Request,
  pathname: string,
  deps: InterventionsRouteDeps,
): Promise<Response | null> {
  if (pathname === "/api/intervention/bulk" && req.method === "POST") return handleBulk(req, deps);
  if (pathname.startsWith("/api/intervention/") && req.method === "POST") return handleSingleIntervention(req, pathname, deps);
  if (pathname === "/api/emergency-brake" && req.method === "POST") return handleEmergencyBrake(req, deps);
  if (pathname === "/api/daemon/start" && req.method === "POST") return handleDaemonStart(req, deps);
  if (pathname === "/api/daemon/stop" && req.method === "POST") return handleDaemonStop(req, deps);
  if (pathname === "/api/daemon/pause" && req.method === "POST") return handleDaemonPause(req, deps);
  if (pathname === "/api/daemon/resume" && req.method === "POST") return handleDaemonResume(req, deps);
  return null;
}
