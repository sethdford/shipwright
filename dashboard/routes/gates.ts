import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonRes } from "../middleware/json.js";
import type { WaitingRun } from "../services/factory-feed.js";
import type { HitlActs } from "../services/hitl-acts.js";
import { type IssueRef, issueInPath } from "../services/issue-ref.js";
import { budgetView } from "../services/metrics-transforms.js";

export interface GatesRouteDeps {
  home: string;
  readFileOr: (path: string, fallback: string) => string;
  findWorktreeBase: (issue: IssueRef) => string | null;
  auditActor: (req: Request) => string;
  appendAuditLog: (action: string, details: Record<string, unknown>) => void;
  getCostInfo: () => { today_spent: number; daily_budget: number };
  triggerDaemonPatrol: () => void;
  answerRun: HitlActs["answerRun"];
  waitingRuns: () => readonly WaitingRun[];
}

async function handleApprovalDecision(
  req: Request,
  issue: IssueRef,
  approved: boolean,
  deps: GatesRouteDeps,
): Promise<Response> {
  try {
    const { stage, reason } = (await req.json()) as { stage?: unknown; reason?: unknown };
    const said = approved ? stage : reason;
    await deps.answerRun(approved ? "approve" : "reject", issue, typeof said === "string" ? said : undefined);
    const why = approved ? {} : { reason };
    deps.appendAuditLog(approved ? "approval" : "rejection", { issue, stage, ...why, approver: deps.auditActor(req) });
    return jsonRes({ ok: true });
  } catch (err) {
    // For example: the run went on meanwhile, or waits at another stage than the page showed.
    return jsonRes({ error: err instanceof Error ? err.message : String(err) }, 409);
  }
}

function readPipelineQuality(issue: IssueRef, deps: GatesRouteDeps): Response {
  const worktreeBase = deps.findWorktreeBase(issue);
  const quality: Record<string, unknown> = {
    test_coverage: null, lint_errors: null, type_errors: null, tests_passing: null, tests_total: null,
  };
  if (worktreeBase) {
    const dir = join(worktreeBase, ".claude", "pipeline-artifacts");
    const tryRead = (name: string) => {
      const p = join(dir, name);
      if (!existsSync(p)) return null;
      try { return JSON.parse(deps.readFileOr(p, "{}")); } catch { return null; }
    };
    const tr = tryRead("test-results.json");
    if (tr) {
      quality.tests_passing = tr.summary?.passed ?? null;
      quality.tests_total = tr.summary ? tr.summary.passed + tr.summary.failed : null;
      quality.test_coverage = tr.coverage ?? null;
    }
    const cov = quality.test_coverage === null ? tryRead("coverage.json") : null;
    if (cov) quality.test_coverage = cov.total?.lines?.pct ?? cov.percentage ?? null;
    const lint = tryRead("lint-results.json");
    if (lint) quality.lint_errors = lint.errorCount ?? lint.errors ?? null;
    const types = tryRead("type-check.json");
    if (types) quality.type_errors = types.errorCount ?? types.errors ?? null;
  }
  return jsonRes({ quality });
}

function handleDaemonConfigAndPatrol(req: Request, pathname: string, deps: GatesRouteDeps): Response | null {
  if (pathname === "/api/daemon/config" && req.method === "GET") {
    try {
      const paths = [join(process.cwd(), ".claude", "daemon-config.json"), join(deps.home, ".claude", "daemon-config.json")];
      let config: Record<string, unknown> = {};
      for (const p of paths) {
        if (existsSync(p)) { config = JSON.parse(readFileSync(p, "utf-8")); break; }
      }
      const budget = budgetView(deps.getCostInfo());
      const paused = existsSync(join(deps.home, ".shipwright", "daemon-pause.flag"));
      return jsonRes({ config, budget, paused });
    } catch (err) {
      return jsonRes({ ok: false, error: String(err) }, 500);
    }
  }
  if (pathname === "/api/daemon/patrol" && req.method === "POST") {
    try {
      deps.triggerDaemonPatrol();
      deps.appendAuditLog("daemon-control", { op: "patrol", actor: deps.auditActor(req) });
      return jsonRes({ ok: true, action: "patrol_triggered" });
    } catch (err) {
      return jsonRes({ ok: false, error: String(err) }, 500);
    }
  }
  return null;
}

async function handleApprovalRoutes(req: Request, pathname: string, deps: GatesRouteDeps): Promise<Response | null> {
  if (pathname === "/api/approval-gates" && req.method === "GET") {
    return jsonRes({ pending: deps.waitingRuns() });
  }
  if (/^\/api\/approval-gates\/[^/]+\/(approve|reject)$/.test(pathname) && req.method === "POST") {
    const issue = issueInPath(pathname);
    if (!issue) return jsonRes({ error: "Invalid issue" }, 400);
    return handleApprovalDecision(req, issue, pathname.endsWith("/approve"), deps);
  }
  return null;
}

export async function handleGatesAndDaemonRoute(
  req: Request,
  pathname: string,
  deps: GatesRouteDeps,
): Promise<Response | null> {
  const approval = await handleApprovalRoutes(req, pathname, deps);
  if (approval) return approval;
  if (/^\/api\/pipeline\/[^/]+\/quality$/.test(pathname) && req.method === "GET") {
    const issue = issueInPath(pathname);
    return issue ? readPipelineQuality(issue, deps) : jsonRes({ error: "Invalid issue" }, 400);
  }
  return handleDaemonConfigAndPatrol(req, pathname, deps);
}
