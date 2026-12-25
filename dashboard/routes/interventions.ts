import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { jsonRes } from "../middleware/json.js";
import type { HitlActs } from "../services/hitl-acts.js";
import { type IssueRef, issueInPath } from "../services/issue-ref.js";
import type { RunAction, runActions } from "../services/run-interventions.js";

type TreeSignalResult = Awaited<ReturnType<typeof runActions>>[number];

export interface InterventionsRouteDeps {
  home: string;
  daemonStatePath: string;
  readDaemonState: () => Record<string, unknown> | null;
  activeJob: (issue: IssueRef) => Record<string, unknown> | null;
  runBulkIntervention: (
    issues: IssueRef[],
    jobs: Array<Record<string, unknown> | null>,
    action: RunAction,
  ) => Promise<unknown>;
  runActions: (
    issues: IssueRef[],
    jobs: Array<Record<string, unknown> | null>,
    action: RunAction,
  ) => Promise<TreeSignalResult[]>;
  answerRun: HitlActs["answerRun"];
  treeOk: (r: TreeSignalResult) => boolean;
  runEmergencyBrake: (state: Record<string, unknown> | null) => Promise<Record<string, unknown>>;
  startLocalDaemon: () => void;
  stopLocalDaemon: () => void;
  signalPid: (pid: unknown, signal: "SIGTERM") => void;
  auditActor: (req: Request) => string;
  appendAuditLog: (action: string, details: Record<string, unknown>) => void;
}

/**
 * Says first that a person wants the run to end. Its process is stopped right after, and without
 * this the daemon would take that for a crash and start the issue again.
 */
async function stopForGood(issue: IssueRef, deps: InterventionsRouteDeps): Promise<boolean> {
  return deps.answerRun("reject", issue, "Stopped on the dashboard").then(
    () => true,
    () => false,
  );
}

async function handleBulk(req: Request, deps: InterventionsRouteDeps): Promise<Response> {
  try {
    const { issues, action } = (await req.json()) as { issues: IssueRef[]; action: string };
    if (!Array.isArray(issues) || !action) return jsonRes({ error: "Missing issues array or action" }, 400);
    if (!["pause", "resume", "abort"].includes(action)) return jsonRes({ error: `Unknown action: ${action}` }, 400);
    if (action === "abort") for (const issue of issues) await stopForGood(issue, deps);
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
  const issue = issueInPath(pathname);
  const action = parts[4];
  if (!issue || !action) return jsonRes({ error: "Invalid intervention" }, 400);
    try {
    if (action === "pause" || action === "resume" || action === "abort") {
      const job = deps.activeJob(issue);
      const told = action === "abort" && (await stopForGood(issue, deps));
      const [r] = await deps.runActions([issue], [job], action);
      deps.appendAuditLog("intervention", { op: action, actor: deps.auditActor(req), issue, ...r });
      return jsonRes({ ok: deps.treeOk(r) || (told && !job), action, issue, ...r });
    }
    if (action !== "message") return jsonRes({ error: "Unknown action" }, 400);
    const { message } = (await req.json()) as { message?: unknown };
    if (typeof message !== "string" || !message.trim()) return jsonRes({ error: "The message is empty" }, 400);
    await deps.answerRun("message", issue, message);
    deps.appendAuditLog("intervention", { op: action, actor: deps.auditActor(req), issue });
    return jsonRes({ ok: true, action, issue });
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

/** The daemon starts nothing while the flag is there. Answers whether it was there already. */
export function pauseIntake(home: string, actor: string): boolean {
  const dir = join(home, ".shipwright");
  const flagPath = join(dir, "daemon-pause.flag");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  if (existsSync(flagPath)) return true;
  writeFileSync(flagPath, JSON.stringify({ paused: true, at: new Date().toISOString(), actor }));
  return false;
}

function handleDaemonPause(req: Request, deps: InterventionsRouteDeps): Response {
  try {
    const wasPaused = pauseIntake(deps.home, deps.auditActor(req));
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
