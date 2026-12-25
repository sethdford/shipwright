import { existsSync } from "node:fs";
import { join } from "node:path";
import { CORS_HEADERS } from "../middleware/constants.js";
import { jsonRes } from "../middleware/json.js";
import { type IssueRef, issueInPath } from "../services/issue-ref.js";
import { failuresOf, reasonsOf } from "../services/run-notes.js";

export interface LogsAndInspectRouteDeps {
  logFileOf: (issue: IssueRef) => string;
  readFileOr: (path: string, fallback: string) => string;
  stripAnsi: (input: string) => string;
  findWorktreeBase: (issue: IssueRef) => string | null;
  readWorktreeDiff: (dir: string) => { diff: string; stats: Record<string, number> };
  readWorktreeChangedFiles: (dir: string) => unknown[];
  readEvents: () => Array<{ ts: string; type: string; issue?: IssueRef; [key: string]: unknown }>;
  /** What the router decided; empty while shipwright has not answered yet. */
  routing: () => readonly Record<string, unknown>[];
  getPlanContent: (issue: IssueRef) => unknown;
  ghCached: <T>(key: string, fn: () => T) => T;
  fetchGithubIssueSummary: (issue: IssueRef) => unknown;
  evaluateBreakerSnapshot: (events: ReadonlyArray<{ ts: string; type: string; [key: string]: unknown }>) => unknown;
  resolveArtifactContent: (worktreeBase: string | null, logFile: string, artifactType: string) => unknown;
  createLogSseResponse: (logFile: string, stripAnsi: (s: string) => string, corsHeaders: Record<string, string>) => Response;
}

function readPipelineTestResults(issue: IssueRef, deps: LogsAndInspectRouteDeps): Response {
  const worktreeBase = deps.findWorktreeBase(issue);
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

function handlePipelineSubroute(pathname: string, deps: LogsAndInspectRouteDeps): Response | null {
  if (!/^\/api\/pipeline\/[^/]+\/(diff|files|test-results|reasoning|failures)$/.test(pathname)) return null;
  const issue = issueInPath(pathname);
  if (!issue) return jsonRes({ error: "Invalid issue" }, 400);
  if (pathname.endsWith("/diff")) {
    const worktreeBase = deps.findWorktreeBase(issue);
    const { diff, stats } = worktreeBase && existsSync(worktreeBase)
      ? deps.readWorktreeDiff(worktreeBase)
      : { diff: "", stats: { files_changed: 0, insertions: 0, deletions: 0 } };
    return jsonRes({ diff, stats, worktree: worktreeBase || "" });
  }
  if (pathname.endsWith("/files")) {
    const worktreeBase = deps.findWorktreeBase(issue);
    const files = worktreeBase && existsSync(worktreeBase) ? deps.readWorktreeChangedFiles(worktreeBase) : [];
    return jsonRes({ files });
  }
  if (pathname.endsWith("/test-results")) return readPipelineTestResults(issue, deps);
  const events = deps.readEvents();
  return pathname.endsWith("/reasoning")
    ? jsonRes({ reasoning: reasonsOf(events, issue, deps.routing()) })
    : jsonRes({ failures: failuresOf(events, issue) });
}

function handleLogsSubroute(pathname: string, deps: LogsAndInspectRouteDeps): Response | null {
  if (pathname.startsWith("/api/plans/")) {
    const issue = issueInPath(pathname);
    return issue ? jsonRes(deps.getPlanContent(issue)) : jsonRes({ error: "Invalid issue number" }, 400);
  }
  if (pathname.match(/^\/api\/logs\/[^/]+\/stream$/)) {
    const issue = issueInPath(pathname);
    if (!issue) return jsonRes({ error: "Invalid issue number" }, 400);
    const logFile = deps.logFileOf(issue);
    return existsSync(logFile)
      ? deps.createLogSseResponse(logFile, deps.stripAnsi, CORS_HEADERS)
      : jsonRes({ error: "Log file not found" }, 404);
  }
  if (pathname.startsWith("/api/logs/")) {
    const issue = issueInPath(pathname);
    if (!issue) return jsonRes({ error: "Invalid issue number" }, 400);
    const raw = deps.readFileOr(deps.logFileOf(issue), "");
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
    const issue = issueInPath(pathname);
    const artifactType = parts[4] || "";
    if (!issue || !artifactType) {
      return jsonRes({ error: "Invalid issue or artifact type" }, 400);
    }
    return jsonRes(deps.resolveArtifactContent(deps.findWorktreeBase(issue), deps.logFileOf(issue), artifactType));
  }
  if (pathname.startsWith("/api/github/")) {
    const issue = issueInPath(pathname);
    if (!issue) return jsonRes({ error: "Invalid issue number" }, 400);
    return jsonRes(deps.ghCached(`github-${issue}`, () => deps.fetchGithubIssueSummary(issue)));
  }
  if (pathname.startsWith("/api/events/")) {
    const issue = issueInPath(pathname);
    if (!issue) return jsonRes({ error: "Invalid issue number" }, 400);
    return jsonRes({ events: deps.readEvents().filter((e) => e.issue === issue) });
  }
  return null;
}
