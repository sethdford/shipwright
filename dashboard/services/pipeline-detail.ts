import { existsSync, readFileSync, statSync, watch } from "node:fs";
import { join } from "node:path";
import type { ProofReceiptArtifact } from "./durability-reader.js";

export interface PipelineDetail {
  issue: number;
  title: string;
  stage: string;
  stageHistory: Array<{ stage: string; duration_s: number; ts: string }>;
  plan: string;
  design: string;
  dod: string;
  intake: Record<string, unknown> | null;
  elapsed_s: number;
  branch: string;
  prLink: string;
  proofReceipt?: ProofReceiptArtifact;
  teamPlan?: string;
  mergeRisk?: Record<string, unknown>;
  securityAudit?: string;
}

function readFileOr(filePath: string, fallback: string): string {
  try {
    if (existsSync(filePath)) return readFileSync(filePath, "utf-8");
  } catch {
    /* ignore */
  }
  return fallback;
}

export function readWorktreeBranch(worktreeBase: string): string {
  try {
    const dotGit = join(worktreeBase, ".git");
    if (!existsSync(dotGit)) return "";
    let headPath = join(dotGit, "HEAD");
    if (!statSync(dotGit).isDirectory()) {
      const gitContent = readFileSync(dotGit, "utf-8").trim();
      if (gitContent.startsWith("gitdir:")) {
        headPath = join(gitContent.replace("gitdir:", "").trim(), "HEAD");
      }
    }
    if (!existsSync(headPath)) return "";
    const ref = readFileSync(headPath, "utf-8").trim();
    return ref.startsWith("ref: refs/heads/")
      ? ref.replace("ref: refs/heads/", "")
      : ref.substring(0, 12);
  } catch {
    return "";
  }
}

function collectIssueEvents(
  events: Array<Record<string, unknown>>,
  issue: number,
): {
  stageHistory: Array<{ stage: string; duration_s: number; ts: string }>;
  currentStage: string;
  prLink: string;
  pipelineStartEpoch: number;
} {
  const stageHistory: Array<{ stage: string; duration_s: number; ts: string }> = [];
  let currentStage = "";
  let prLink = "";
  let pipelineStartEpoch = 0;
  for (const e of events) {
    if (e.issue !== issue) continue;
    if (e.type === "pipeline.started") pipelineStartEpoch = (e.ts_epoch as number) || 0;
    if (e.type === "stage.completed") {
      stageHistory.push({
        stage: String(e.stage || ""),
        duration_s: (e.duration_s as number) || 0,
        ts: String(e.ts || ""),
      });
    }
    if (e.type === "stage.started") currentStage = String(e.stage || "");
    if (e.type === "pipeline.completed" && e.pr_url) prLink = String(e.pr_url);
  }
  return { stageHistory, currentStage, prLink, pipelineStartEpoch };
}

function readWorktreeArtifacts(worktreeBase: string): {
  plan: string;
  design: string;
  dod: string;
  intake: Record<string, unknown> | null;
  branch: string;
} {
  const artifactsDir = join(worktreeBase, ".claude", "pipeline-artifacts");
  let intake: Record<string, unknown> | null = null;
  const intakeRaw = readFileOr(join(artifactsDir, "intake.json"), "");
  if (intakeRaw) {
    try {
      intake = JSON.parse(intakeRaw);
    } catch {
      /* ignore */
    }
  }
  return {
    plan: readFileOr(join(artifactsDir, "plan.md"), ""),
    design: readFileOr(join(artifactsDir, "design.md"), ""),
    dod: readFileOr(join(artifactsDir, "dod.md"), ""),
    intake,
    branch: readWorktreeBranch(worktreeBase),
  };
}

export function readPipelineDetail(deps: {
  issue: number;
  events: Array<Record<string, unknown>>;
  daemonState: Record<string, unknown> | null;
  worktreeBase: string | null;
  readProofArtifacts?: (worktreeBase: string) => Record<string, unknown>;
  now?: number;
}): PipelineDetail {
  const { stageHistory, currentStage, prLink, pipelineStartEpoch } =
    collectIssueEvents(deps.events, deps.issue);
  let title = "";
  for (const job of (deps.daemonState?.active_jobs as Array<Record<string, unknown>>) || []) {
    if ((job.issue as number) === deps.issue) title = String(job.title || "");
  }
  const wt = deps.worktreeBase
    ? readWorktreeArtifacts(deps.worktreeBase)
    : { plan: "", design: "", dod: "", intake: null, branch: "" };
  const proof = deps.worktreeBase && deps.readProofArtifacts
    ? deps.readProofArtifacts(deps.worktreeBase)
    : {};
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  return {
    issue: deps.issue,
    title,
    stage: currentStage,
    stageHistory,
    ...wt,
    elapsed_s: pipelineStartEpoch > 0 ? now - pipelineStartEpoch : 0,
    prLink,
    ...proof,
  };
}

function enqueueLogLines(
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  text: string,
  stripAnsi: (s: string) => string,
  skipEmpty: boolean,
): void {
  for (const line of stripAnsi(text).split("\n")) {
    if (!skipEmpty || line) {
      controller.enqueue(encoder.encode(`data: ${line}\n\n`));
    }
  }
}

function startLogWatcher(
  logFile: string,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  stripAnsi: (s: string) => string,
): ReturnType<typeof watch> {
  let lastSize = 0;
  try {
    const existing = readFileSync(logFile, "utf-8");
    lastSize = existing.length;
    enqueueLogLines(controller, encoder, existing, stripAnsi, false);
  } catch { /* ignore */ }
  return watch(logFile, () => {
    try {
      const content = readFileSync(logFile, "utf-8");
      if (content.length > lastSize) {
        const delta = content.slice(lastSize);
        lastSize = content.length;
        enqueueLogLines(controller, encoder, delta, stripAnsi, true);
      }
    } catch { /* file may have been removed */ }
  });
}

export function createLogSseResponse(
  logFile: string,
  stripAnsi: (s: string) => string,
  corsHeaders: Record<string, string>,
): Response {
  const encoder = new TextEncoder();
  let sseWatcher: ReturnType<typeof watch> | null = null;
  let sseHeartbeat: ReturnType<typeof setInterval> | null = null;
  const cleanup = () => {
    try { sseWatcher?.close(); } catch {}
    sseWatcher = null;
    if (sseHeartbeat) clearInterval(sseHeartbeat);
    sseHeartbeat = null;
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      sseWatcher = startLogWatcher(logFile, controller, encoder, stripAnsi);
      controller.enqueue(encoder.encode(":ok\n\n"));
      sseHeartbeat = setInterval(() => {
        try { controller.enqueue(encoder.encode(":\n\n")); } catch { cleanup(); }
      }, 15000);
    },
    cancel() { cleanup(); },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      ...corsHeaders,
    },
  });
}
