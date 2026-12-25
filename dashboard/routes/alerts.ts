import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonRes } from "../middleware/json.js";
import { type IssueRef, issueInPath, issueLabel } from "../services/issue-ref.js";
import { durationText } from "../services/run-interventions.js";

export interface AlertItem {
  type: string;
  severity: string;
  message: string;
  issue?: IssueRef;
  actions?: string[];
}

export interface AlertsRouteDeps {
  heartbeatDir: string;
  readEvents: () => Array<{ type?: string; issue?: IssueRef; ts_epoch?: number; result?: string }>;
  readDaemonState: () => Record<string, unknown> | null;
  getCostInfo: () => {
    pct_used: number;
    today_spent: number;
    daily_budget: number;
    total_spent?: number;
  };
  getFleetState: () => {
    pipelines?: Array<{
      issue?: IssueRef;
      stage?: string;
      stagesDone?: Array<string | { duration_s?: number }>;
      elapsed_s?: number;
      iteration?: number;
      maxIterations?: number;
      cost?: number;
    }>;
  };
  getMetricsHistory: (days: number) => {
    success_rate?: number | null;
    stage_durations?: Record<string, number>;
    avg_duration_s?: number;
    total_completed?: number;
    total_failed?: number;
  };
}

type AlertSources = Pick<AlertsRouteDeps, "heartbeatDir" | "readEvents" | "readDaemonState" | "getCostInfo">;

const ALL_STAGES = [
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

function collectStaleHeartbeatAlerts(heartbeatDir: string, now: number): AlertItem[] {
  const alerts: AlertItem[] = [];
  if (!existsSync(heartbeatDir)) return alerts;
  try {
    for (const file of readdirSync(heartbeatDir).filter((f) => f.endsWith(".json"))) {
      try {
        const hb = JSON.parse(readFileSync(join(heartbeatDir, file), "utf-8"));
        const hbEpoch = Math.floor(new Date(hb.updated_at || "").getTime() / 1000);
        if (hbEpoch > 0 && now - hbEpoch > 300) {
          alerts.push({
            type: "stale_heartbeat",
            severity: "warning",
            message: `Agent heartbeat for ${file.replace(".json", "")} is ${Math.round((now - hbEpoch) / 60)}min stale`,
            issue: (hb.issue as IssueRef) || undefined,
            actions: ["abort", "investigate"],
          });
        }
      } catch { /* skip malformed */ }
    }
  } catch { /* ignore */ }
  return alerts;
}

function collectStuckPipelineAlerts(
  events: Array<{ type?: string; issue?: IssueRef; ts_epoch?: number }>,
  daemonState: Record<string, unknown> | null,
  now: number,
): AlertItem[] {
  const alerts: AlertItem[] = [];
  const activeJobs = (daemonState?.active_jobs as Array<Record<string, unknown>>) || [];
  for (const job of activeJobs) {
    const issue = (job.issue as IssueRef) || 0;
    let lastStageEpoch = 0;
    for (const e of events) {
      if (e.issue === issue && (e.type === "stage.started" || e.type === "stage.completed")) {
        lastStageEpoch = Math.max(lastStageEpoch, e.ts_epoch || 0);
      }
    }
    if (lastStageEpoch > 0 && now - lastStageEpoch > 1800) {
      alerts.push({
        type: "stuck_pipeline",
        severity: "warning",
        message: `Run ${issueLabel(issue)} has had no stage change for ${durationText(now - lastStageEpoch)}`,
        issue,
        actions: ["pause", "abort", "message"],
      });
    }
  }
  return alerts;
}

function collectPipelineAndBudgetAlerts(deps: AlertSources, now: number): AlertItem[] {
  const events = deps.readEvents();
  const daemonState = deps.readDaemonState();
  const costInfo = deps.getCostInfo();
  const alerts: AlertItem[] = collectStuckPipelineAlerts(events, daemonState, now);

  if (costInfo.pct_used > 80) {
    alerts.push({
      type: "budget_warning",
      severity: costInfo.pct_used > 95 ? "critical" : "warning",
      message: `Budget usage at ${costInfo.pct_used}% ($${costInfo.today_spent}/$${costInfo.daily_budget})`,
      actions: ["pause_daemon"],
    });
  }
  const queueDepth = ((daemonState?.queued as Array<unknown>) || []).length;
  if (queueDepth > 10) {
    alerts.push({
      type: "queue_depth",
      severity: queueDepth > 20 ? "critical" : "warning",
      message: `Queue depth is ${queueDepth} issues`,
      actions: ["scale_up"],
    });
  }
  const failuresLastHour = events.filter(
    (e) => e.type === "pipeline.completed" && e.result !== "success" && (e.ts_epoch || 0) >= now - 3600,
  ).length;
  if (failuresLastHour > 3) {
    alerts.push({
      type: "failure_spike",
      severity: "critical",
      message: `${failuresLastHour} pipeline failures in the last hour`,
      actions: ["emergency_brake", "review_logs"],
    });
  }
  return alerts;
}

/** All that needs a look now. */
export function currentAlerts(deps: AlertSources): AlertItem[] {
  const now = Math.floor(Date.now() / 1000);
  return [
    ...collectPipelineAndBudgetAlerts(deps, now),
    ...collectStaleHeartbeatAlerts(deps.heartbeatDir, now),
  ];
}

function computePrediction(issue: IssueRef, deps: AlertsRouteDeps): Response {
  try {
    const pipeline = deps.getFleetState().pipelines?.find((p) => p.issue === issue);
    if (!pipeline) return jsonRes({});
    const history = deps.getMetricsHistory(30);
    const successRate = history.success_rate != null ? history.success_rate / 100 : 0.8;
    const stageDurations = history.stage_durations || {};
    const currentIdx = ALL_STAGES.indexOf((pipeline.stage as string) || "intake");
    let remaining = 0;
    for (let i = Math.max(0, currentIdx); i < ALL_STAGES.length; i++) {
      const dur = stageDurations[ALL_STAGES[i]];
      remaining += typeof dur === "number" && dur > 0 ? dur : (history.avg_duration_s || 600) / ALL_STAGES.length;
    }
    const stagesDone = pipeline.stagesDone || [];
    if (pipeline.elapsed_s && stagesDone.length > 0) {
      const completedTime = stagesDone.reduce(
        (sum, sd) => sum + (typeof sd === "object" && sd ? sd.duration_s || 0 : 0),
        0,
      );
      remaining = Math.max(0, remaining - Math.max(0, Number(pipeline.elapsed_s) - completedTime));
    }
    const progressPct = currentIdx >= 0 ? currentIdx / ALL_STAGES.length : 0;
    const iterRatio = Number(pipeline.iteration || 0) / Number(pipeline.maxIterations || 20);
    const successProb = Math.max(0.05, successRate * (1 - iterRatio * 0.5));
    const costInfo = deps.getCostInfo();
    const totalDone = (history.total_completed || 0) + (history.total_failed || 0);
    const avgCost = totalDone > 0 ? (costInfo.total_spent || 0) / totalDone : 2.5;
    const estimatedCost = avgCost * (1 - progressPct) + Number(pipeline.cost || 0);
    return jsonRes({
      eta_s: Math.max(0, Math.round(remaining)),
      success_probability: Math.round(successProb * 100) / 100,
      estimated_cost: Math.round(estimatedCost * 100) / 100,
    });
  } catch {
    return jsonRes({});
  }
}

export function handleAlertsAndPredictionsRoute(
  req: Request,
  pathname: string,
  deps: AlertsRouteDeps,
): Response | null {
  if (pathname === "/api/alerts") {
    return jsonRes({ alerts: currentAlerts(deps) });
  }
  if (pathname.match(/^\/api\/predictions\/[^/]+$/) && req.method === "GET") {
    const issue = issueInPath(pathname);
    if (!issue) return jsonRes({ error: "Invalid issue" }, 400);
    return computePrediction(issue, deps);
  }
  return null;
}
