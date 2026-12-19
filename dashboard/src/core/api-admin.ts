// Admin, gates, DB debug, claims, notifications, and prediction API clients
import { request } from "./api-client";

export const fetchDbEvents = (since = 0, limit = 200) =>
  request<{ events: Array<Record<string, unknown>>; source: string }>(`/api/db/events?since=${since}&limit=${limit}`);

export const fetchDbJobs = (status?: string) =>
  request<{ jobs: Array<Record<string, unknown>>; source: string }>(`/api/db/jobs${status ? `?status=${status}` : ""}`);

export const fetchDbCostsToday = () => request<Record<string, unknown>>("/api/db/costs/today");

export const fetchDbHeartbeats = () =>
  request<{ heartbeats: Array<Record<string, unknown>>; source: string }>("/api/db/heartbeats");

export const fetchDbHealth = () => request<Record<string, unknown>>("/api/db/health");

export const claimIssue = (issue: number, machine: string, repo?: string) =>
  request<{ approved: boolean; claimed_by?: string; error?: string }>("/api/claim", {
    method: "POST",
    body: JSON.stringify({ issue, machine, repo }),
  });

export const releaseIssue = (issue: number, machine?: string, repo?: string) =>
  request<{ ok: boolean }>("/api/claim/release", {
    method: "POST",
    body: JSON.stringify({ issue, machine, repo }),
  });

export const fetchAuditLog = () => request<{ entries: Array<Record<string, unknown>> }>("/api/audit-log");

export const fetchQualityGates = () =>
  request<{
    enabled: boolean;
    rules: Array<{ name: string; operator: string; threshold: number; unit: string }>;
  }>("/api/quality-gates");

export const fetchPipelineQuality = (issue: number | string) =>
  request<{
    quality: Record<string, unknown>;
    gates: Record<string, unknown>;
    results: Array<{ name: string; operator: string; threshold: number; value: unknown; passed: boolean }>;
  }>(`/api/pipeline/${encodeURIComponent(issue)}/quality`);

export const fetchApprovalGates = () =>
  request<{
    enabled: boolean;
    stages: string[];
    pending: Array<{ issue: number; stage: string; requested_at: string }>;
  }>("/api/approval-gates");

export const updateApprovalGates = (config: { enabled?: boolean; stages?: string[] }) =>
  request<{ ok: boolean }>("/api/approval-gates", { method: "POST", body: JSON.stringify(config) });

export const approveGate = (issue: number, stage?: string) =>
  request<{ ok: boolean }>(`/api/approval-gates/${issue}/approve`, { method: "POST", body: JSON.stringify({ stage }) });

export const rejectGate = (issue: number, stage?: string, reason?: string) =>
  request<{ ok: boolean }>(`/api/approval-gates/${issue}/reject`, {
    method: "POST",
    body: JSON.stringify({ stage, reason }),
  });

export const fetchNotificationConfig = () =>
  request<{
    enabled: boolean;
    webhooks: Array<{ url: string; label: string; events: string[]; created_at: string }>;
  }>("/api/notifications/config");

export const addWebhook = (url: string, label?: string, events?: string[]) =>
  request<{ ok: boolean }>("/api/notifications/webhook", {
    method: "POST",
    body: JSON.stringify({ url, label, events }),
  });

export const removeWebhook = (url: string) =>
  request<{ ok: boolean }>("/api/notifications/webhook", { method: "DELETE", body: JSON.stringify({ url }) });

export const testNotification = () => request<{ ok: boolean }>("/api/notifications/test", { method: "POST" });

export const fetchPredictions = (issue: number | string) =>
  request<{ eta_s?: number; success_probability?: number; estimated_cost?: number }>(
    `/api/predictions/${encodeURIComponent(issue)}`,
  ).catch(() => ({}));
