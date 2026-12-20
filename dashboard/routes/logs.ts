import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CORS_HEADERS } from "../middleware/constants.js";

export interface LogsAndInspectRouteDeps {
  home: string;
  logsDir: string;
  readFileOr: (path: string, fallback: string) => string;
  stripAnsi: (input: string) => string;
  findWorktreeBase: (issueNum: number) => string | null;
  readWorktreeDiff: (dir: string) => { diff: string; stats: Record<string, number> };
  readWorktreeChangedFiles: (dir: string) => unknown[];
  readEvents: () => Array<{ ts: string; type: string; issue?: number; [key: string]: unknown }>;
  getPlanContent: (issueNum: number) => unknown;
  ghCached: <T>(key: string, fn: () => T) => T;
  fetchGithubIssueSummary: (issueNum: number) => unknown;
  evaluateBreakerSnapshot: (events: ReadonlyArray<{ ts: string; type: string; [key: string]: unknown }>) => unknown;
  resolveArtifactContent: (worktreeBase: string | null, logsDir: string, issueNum: number, artifactType: string) => unknown;
  createLogSseResponse: (logFile: string, stripAnsi: (s: string) => string, corsHeaders: Record<string, string>) => Response;
}

const REASONING_STAGES = [
  "intake",
  "spec_generation",
  "plan",
  "design",
  "build",
  "test",
  "review",
  "spec_verification",
  "compound_quality",
  "audit",
  "proof",
  "pr",
  "steward",
  "merge",
  "deploy",
  "validate",
  "monitor",
];

function jsonRes(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function parseIssueSegment(pathname: string): number | null {
  const issueNum = parseInt(pathname.split("/")[3] || "0", 10);
  return !issueNum || Number.isNaN(issueNum) ? null : issueNum;
}

function readPipelineTestResults(issueNum: number, deps: LogsAndInspectRouteDeps): Response {
  const worktreeBase = deps.findWorktreeBase(issueNum);
  let testResults: Record<string, unknown> = { available: false };
  if (worktreeBase) {
    const resultsPath = join(worktreeBase, ".claude", "pipeline-artifacts", "test-results.json");
    if (existsSync(resultsPath)) {
      try {
        testResults = JSON.parse(deps.readFileOr(resultsPath, "{}"));
        testResults.available = true;
      } catch { /* ignore */ }
    }
  }
  return jsonRes(testResults);
}

function readPipelineReasoning(issueNum: number, deps: LogsAndInspectRouteDeps): Response {
  const worktreeBase = deps.findWorktreeBase(issueNum);
  let reasoning: Array<Record<string, unknown>> = [];
  if (worktreeBase) {
    const artifactsDir = join(worktreeBase, ".claude", "pipeline-artifacts");
    const reasoningPath = join(artifactsDir, "reasoning.json");
    if (existsSync(reasoningPath)) {
      try {
        const raw = JSON.parse(deps.readFileOr(reasoningPath, "[]"));
        reasoning = Array.isArray(raw) ? raw : [raw];
      } catch { /* ignore */ }
    }
    for (const stage of REASONING_STAGES) {
      const stagePath = join(artifactsDir, `${stage}-reasoning.md`);
      if (existsSync(stagePath)) {
        reasoning.push({ stage, content: deps.readFileOr(stagePath, ""), type: "markdown" });
      }
    }
  }
  return jsonRes({ reasoning });
}

function readPipelineFailures(issueNum: number, deps: LogsAndInspectRouteDeps): Response {
  const failures: Array<Record<string, unknown>> = [];
  const memDir = join(deps.home, ".shipwright", "memory");
  if (existsSync(memDir)) {
    try {
      for (const d of readdirSync(memDir)) {
        const failPath = join(memDir, d, "failures.json");
        if (!existsSync(failPath)) continue;
        try {
          const data = JSON.parse(deps.readFileOr(failPath, "[]"));
          const items = Array.isArray(data) ? data : [data];
          for (const item of items) {
            if (item.issue === issueNum || !item.issue) failures.push(item);
          }
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }
  for (const evt of deps.readEvents()) {
    if (evt.issue === issueNum && String(evt.type || "").includes("failed")) {
      failures.push(evt);
    }
  }
  return jsonRes({ failures });
}

function handlePipelineSubroute(pathname: string, deps: LogsAndInspectRouteDeps): Response | null {
  if (/^\/api\/pipeline\/\d+\/diff$/.test(pathname)) {
    const issueNum = parseIssueSegment(pathname);
    if (!issueNum) return jsonRes({ error: "Invalid issue" }, 400);
    const worktreeBase = deps.findWorktreeBase(issueNum);
    const { diff, stats } = worktreeBase && existsSync(worktreeBase)
      ? deps.readWorktreeDiff(worktreeBase)
      : { diff: "", stats: { files_changed: 0, insertions: 0, deletions: 0 } };
    return jsonRes({ diff, stats, worktree: worktreeBase || "" });
  }
  if (/^\/api\/pipeline\/\d+\/files$/.test(pathname)) {
    const issueNum = parseIssueSegment(pathname);
    if (!issueNum) return jsonRes({ error: "Invalid issue" }, 400);
    const worktreeBase = deps.findWorktreeBase(issueNum);
    const files = worktreeBase && existsSync(worktreeBase) ? deps.readWorktreeChangedFiles(worktreeBase) : [];
    return jsonRes({ files });
  }
  if (/^\/api\/pipeline\/\d+\/test-results$/.test(pathname)) {
    return readPipelineTestResults(parseInt(pathname.split("/")[3] || "0", 10), deps);
  }
  if (/^\/api\/pipeline\/\d+\/reasoning$/.test(pathname)) {
    return readPipelineReasoning(parseInt(pathname.split("/")[3] || "0", 10), deps);
  }
  if (/^\/api\/pipeline\/\d+\/failures$/.test(pathname)) {
    return readPipelineFailures(parseInt(pathname.split("/")[3] || "0", 10), deps);
  }
  return null;
}

function handleLogsSubroute(pathname: string, deps: LogsAndInspectRouteDeps): Response | null {
  if (pathname.startsWith("/api/plans/")) {
    const issueNum = parseIssueSegment(pathname);
    return issueNum ? jsonRes(deps.getPlanContent(issueNum)) : jsonRes({ error: "Invalid issue number" }, 400);
  }
  if (pathname.match(/^\/api\/logs\/\d+\/stream$/)) {
    const issueNum = parseIssueSegment(pathname);
    if (!issueNum) return jsonRes({ error: "Invalid issue number" }, 400);
    const logFile = join(deps.logsDir, `issue-${issueNum}.log`);
    return existsSync(logFile)
      ? deps.createLogSseResponse(logFile, deps.stripAnsi, CORS_HEADERS)
      : jsonRes({ error: "Log file not found" }, 404);
  }
  if (pathname.startsWith("/api/logs/")) {
    const issueNum = parseIssueSegment(pathname);
    if (!issueNum) return jsonRes({ error: "Invalid issue number" }, 400);
    const raw = deps.readFileOr(join(deps.logsDir, `issue-${issueNum}.log`), "");
    return jsonRes({ content: deps.stripAnsi(raw) });
  }
  return null;
}

export function handleLogsAndInspectRoute(
  req: Request,
  pathname: string,
  deps: LogsAndInspectRouteDeps,
): Response | null {
  const logsSub = handleLogsSubroute(pathname, deps);
  if (logsSub) return logsSub;
  const pipelineSub = handlePipelineSubroute(pathname, deps);
  if (pipelineSub) return pipelineSub;
  if (pathname === "/api/breaker" && req.method === "GET") {
    return jsonRes(deps.evaluateBreakerSnapshot(deps.readEvents()));
  }
  if (pathname.startsWith("/api/artifacts/")) {
    const parts = pathname.split("/");
    const issueNum = parseInt(parts[3] || "0", 10);
    const artifactType = parts[4] || "";
    if (!issueNum || Number.isNaN(issueNum) || !artifactType) {
      return jsonRes({ error: "Invalid issue or artifact type" }, 400);
    }
    return jsonRes(deps.resolveArtifactContent(deps.findWorktreeBase(issueNum), deps.logsDir, issueNum, artifactType));
  }
  if (pathname.startsWith("/api/github/")) {
    const issueNum = parseIssueSegment(pathname);
    if (!issueNum) return jsonRes({ error: "Invalid issue number" }, 400);
    return jsonRes(deps.ghCached(`github-${issueNum}`, () => deps.fetchGithubIssueSummary(issueNum)));
  }
  if (pathname.startsWith("/api/events/")) {
    const issueNum = parseIssueSegment(pathname);
    if (!issueNum) return jsonRes({ error: "Invalid issue number" }, 400);
    return jsonRes({ events: deps.readEvents().filter((e) => e.issue === issueNum) });
  }
  return null;
}
