import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CORS_HEADERS } from "../middleware/constants.js";
import { normalizeBudgetView } from "../services/metrics-transforms.js";

export interface GatesRouteDeps {
  home: string;
  budgetFile: string;
  readFileOr: (path: string, fallback: string) => string;
  findWorktreeBase: (issueNum: number) => string | null;
  auditActor: (req: Request) => string;
  appendAuditLog: (action: string, details: Record<string, unknown>) => void;
  getCostInfo: () => { today_spent: number };
  triggerDaemonPatrol: () => void;
}

const DEFAULT_QUALITY_GATES = {
  enabled: false,
  rules: [
    { name: "test_coverage", operator: ">=", threshold: 80, unit: "%" },
    { name: "lint_errors", operator: "<=", threshold: 0, unit: "errors" },
    { name: "type_errors", operator: "<=", threshold: 0, unit: "errors" },
  ],
};

function jsonRes(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function writeAtomicJson(dir: string, filePath: string, data: unknown): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, filePath);
}

function readApprovalConfig(home: string, readFileOr: (p: string, f: string) => string) {
  const configPath = join(home, ".shipwright", "approval-gates.json");
  const current = existsSync(configPath)
    ? JSON.parse(readFileOr(configPath, '{"enabled":false,"stages":[],"pending":[]}'))
    : { enabled: false, stages: [], pending: [] };
  return { configPath, current };
}

function writeWorktreeApproval(
  issueNum: number,
  payload: Record<string, unknown>,
  findWorktreeBase: (n: number) => string | null,
): void {
  const worktreeBase = findWorktreeBase(issueNum);
  if (!worktreeBase) return;
  const artifactsDir = join(worktreeBase, ".claude", "pipeline-artifacts");
  if (!existsSync(artifactsDir)) mkdirSync(artifactsDir, { recursive: true });
  writeFileSync(join(artifactsDir, "human-approval.txt"), JSON.stringify(payload));
}

async function handleApprovalDecision(
  req: Request,
  issueNum: number,
  approved: boolean,
  deps: GatesRouteDeps,
): Promise<Response> {
  try {
    const body = (await req.json()) as { stage?: string; reason?: string; approver?: string };
    const { configPath, current } = readApprovalConfig(deps.home, deps.readFileOr);
    current.pending = (current.pending || []).filter(
      (p: { issue?: number; stage?: string }) =>
        !(p.issue === issueNum && (!body.stage || p.stage === body.stage)),
    );
    const actor = deps.auditActor(req);
    writeWorktreeApproval(
      issueNum,
      { approved, stage: body.stage, ...(approved ? {} : { reason: body.reason }), approver: actor, timestamp: new Date().toISOString() },
      deps.findWorktreeBase,
    );
    writeAtomicJson(join(deps.home, ".shipwright"), configPath, current);
    deps.appendAuditLog(approved ? "approval" : "rejection", {
      issue: issueNum, stage: body.stage, ...(approved ? {} : { reason: body.reason }), approver: actor,
    });
    return jsonRes({ ok: true });
  } catch (err) {
    return jsonRes({ error: String(err) }, 400);
  }
}

function evalQualityRules(
  quality: Record<string, unknown>,
  rules: Array<{ name: string; operator: string; threshold: number }>,
) {
  return rules.map((rule) => {
    const value = quality[rule.name];
    let passed = false;
    if (value !== null && value !== undefined) {
      const n = Number(value);
      passed =
        (rule.operator === ">=" && n >= rule.threshold) ||
        (rule.operator === "<=" && n <= rule.threshold) ||
        (rule.operator === ">" && n > rule.threshold) ||
        (rule.operator === "<" && n < rule.threshold);
    }
    return { ...rule, value, passed };
  });
}

function readPipelineQuality(issueNum: number, deps: GatesRouteDeps): Response {
  const worktreeBase = deps.findWorktreeBase(issueNum);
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
      quality.tests_passing = tr.passing ?? tr.numPassed ?? null;
      quality.tests_total = tr.total ?? tr.numTests ?? null;
      quality.test_coverage = tr.coverage ?? null;
    }
    const cov = quality.test_coverage === null ? tryRead("coverage.json") : null;
    if (cov) quality.test_coverage = cov.total?.lines?.pct ?? cov.percentage ?? null;
    const lint = tryRead("lint-results.json");
    if (lint) quality.lint_errors = lint.errorCount ?? lint.errors ?? null;
    const types = tryRead("type-check.json");
    if (types) quality.type_errors = types.errorCount ?? types.errors ?? null;
  }
  const configPath = join(deps.home, ".shipwright", "quality-gates.json");
  const gateConfig = existsSync(configPath)
    ? JSON.parse(deps.readFileOr(configPath, '{"enabled":false,"rules":[]}'))
    : { enabled: false, rules: [] };
  const results = gateConfig.enabled && gateConfig.rules ? evalQualityRules(quality, gateConfig.rules) : [];
  return jsonRes({ quality, gates: gateConfig, results });
}

function handleDaemonConfigAndPatrol(req: Request, pathname: string, deps: GatesRouteDeps): Response | null {
  if (pathname === "/api/daemon/config" && req.method === "GET") {
    try {
      const paths = [join(process.cwd(), ".claude", "daemon-config.json"), join(deps.home, ".claude", "daemon-config.json")];
      let config: Record<string, unknown> = {};
      for (const p of paths) {
        if (existsSync(p)) { config = JSON.parse(readFileSync(p, "utf-8")); break; }
      }
      let rawBudget: Record<string, unknown> = {};
      try { if (existsSync(deps.budgetFile)) rawBudget = JSON.parse(readFileSync(deps.budgetFile, "utf-8")); } catch { /* ignore */ }
      const budget = normalizeBudgetView(rawBudget, deps.getCostInfo().today_spent);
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
    return jsonRes(readApprovalConfig(deps.home, deps.readFileOr).current);
  }
  if (pathname === "/api/approval-gates" && req.method === "POST") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const { configPath, current } = readApprovalConfig(deps.home, deps.readFileOr);
      if (body.enabled !== undefined) current.enabled = body.enabled;
      if (body.stages) current.stages = body.stages;
      writeAtomicJson(join(deps.home, ".shipwright"), configPath, current);
      return jsonRes({ ok: true, config: current });
    } catch (err) {
      return jsonRes({ error: String(err) }, 400);
    }
  }
  if (/^\/api\/approval-gates\/\d+\/(approve|reject)$/.test(pathname) && req.method === "POST") {
    return handleApprovalDecision(req, parseInt(pathname.split("/")[3] || "0", 10), pathname.endsWith("/approve"), deps);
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
  if (pathname === "/api/quality-gates" && req.method === "GET") {
    const p = join(deps.home, ".shipwright", "quality-gates.json");
    return jsonRes(existsSync(p) ? JSON.parse(deps.readFileOr(p, '{"enabled":false,"rules":[]}')) : DEFAULT_QUALITY_GATES);
  }
  if (pathname === "/api/quality-gates" && req.method === "POST") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      writeAtomicJson(join(deps.home, ".shipwright"), join(deps.home, ".shipwright", "quality-gates.json"), body);
      return jsonRes({ ok: true });
    } catch (err) {
      return jsonRes({ error: String(err) }, 400);
    }
  }
  if (/^\/api\/pipeline\/\d+\/quality$/.test(pathname) && req.method === "GET") {
    return readPipelineQuality(parseInt(pathname.split("/")[3] || "0", 10), deps);
  }
  return handleDaemonConfigAndPatrol(req, pathname, deps);
}
