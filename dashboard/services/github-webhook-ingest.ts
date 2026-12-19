import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface WebhookWorkItem {
  readonly pool: string;
  readonly runId: string;
  readonly dedupeKey: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface WebhookEnqueueStore {
  enqueue(item: WebhookWorkItem): { readonly status: "enqueued" | "deduplicated"; readonly workId: string };
}

export interface GitHubWebhookHttpResult {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface GitHubWebhookRequestInput {
  readonly home: string;
  readonly rawBody: string;
  readonly eventType: string;
  readonly deliveryId: string;
  readonly signature: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly store?: WebhookEnqueueStore;
}

/** Constant-time HMAC-SHA256 verification for GitHub `X-Hub-Signature-256` headers. */
export function verifyGitHubWebhookSignature(rawBody: string, signatureHeader: string, secret: string): boolean {
  if (!secret || !signatureHeader.startsWith("sha256=")) return false;
  const receivedHex = signatureHeader.slice("sha256=".length).trim();
  if (!/^[a-f0-9]{64}$/i.test(receivedHex)) return false;
  const expectedHex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(receivedHex.toLowerCase(), "hex");
  const b = Buffer.from(expectedHex.toLowerCase(), "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Resolves the configured HMAC webhook secret from env or `~/.shipwright/webhook-secret`. */
export function resolveWebhookSecret(
  home: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const fromEnv = env.SHIPWRIGHT_WEBHOOK_SECRET?.trim();
  if (fromEnv) return fromEnv;
  const secretFile = join(home, ".shipwright", "webhook-secret");
  if (!existsSync(secretFile)) return null;
  try {
    const val = readFileSync(secretFile, "utf8").trim();
    return val || null;
  } catch {
    return null;
  }
}

function sanitizeTitle(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/[\r\n\t]+/g, " ").trim().slice(0, 200) : "";
}

type WebhookPlan = {
  readonly kind: "ping" | "ignore" | "enqueue";
  readonly reason?: string;
  readonly item?: WebhookWorkItem;
};

function planIssueWebhook(deliveryId: string, payload: Record<string, unknown>, watchLabel: string): WebhookPlan {
  const action = typeof payload.action === "string" ? payload.action : "";
  const issue = (payload.issue ?? {}) as Record<string, unknown>;
  const num = issue.number;
  if (typeof num !== "number" || !Number.isInteger(num) || num <= 0 || issue.state === "closed") {
    return { kind: "ignore", reason: "issue missing or closed" };
  }
  const labels = Array.isArray(issue.labels)
    ? issue.labels.map((l) => (l && typeof l === "object" ? String((l as { name?: unknown }).name ?? "") : "")).filter(Boolean)
    : [];
  const labelObj = (payload.label ?? {}) as { name?: unknown };
  const matched =
    (action === "labeled" && labelObj.name === watchLabel) || (action === "opened" && labels.includes(watchLabel));
  if (!matched) return { kind: "ignore", reason: `issues.${action} does not match label '${watchLabel}'` };
  const repo = String(((payload.repository ?? {}) as { full_name?: unknown }).full_name ?? "unknown/repo");
  return {
    kind: "enqueue",
    item: {
      pool: "daemon:issues",
      runId: `issue-${num}`,
      dedupeKey: `issue:${num}:attempt:0`,
      payload: {
        issue: num,
        title: sanitizeTitle(issue.title),
        template: "autonomous",
        priorityLane: labels.some((l) => l === "P0" || l === "urgent" || l === "security"),
        retryAttempt: 0,
        attempts: [],
        source: "github_webhook",
        deliveryId,
        repository: repo,
      },
    },
  };
}

function planWorkflowWebhook(deliveryId: string, payload: Record<string, unknown>): WebhookPlan {
  const wf = (payload.workflow_run ?? {}) as Record<string, unknown>;
  if (payload.action !== "completed" || wf.conclusion !== "failure" || typeof wf.id !== "number") {
    return { kind: "ignore", reason: "workflow_run is not a completed failure" };
  }
  const repo = String(((payload.repository ?? {}) as { full_name?: unknown }).full_name ?? "unknown/repo");
  return {
    kind: "enqueue",
    item: {
      pool: "daemon:ci-fix",
      runId: `ci-run-${wf.id}`,
      dedupeKey: `workflow_run:${wf.id}:failure`,
      payload: {
        workflowRunId: wf.id,
        workflowName: sanitizeTitle(wf.name),
        branch: String(wf.head_branch ?? "main").slice(0, 120),
        headSha: String(wf.head_sha ?? "").slice(0, 40),
        repository: repo,
        source: "github_webhook",
        deliveryId,
      },
    },
  };
}

function planWebhookWorkItem(
  eventType: string,
  deliveryId: string,
  payload: Record<string, unknown>,
  watchLabel: string,
): WebhookPlan {
  const ev = eventType.trim().toLowerCase();
  if (ev === "ping") return { kind: "ping", reason: "github webhook ping acknowledged" };
  if (ev === "issues") return planIssueWebhook(deliveryId, payload, watchLabel);
  if (ev === "workflow_run") return planWorkflowWebhook(deliveryId, payload);
  return { kind: "ignore", reason: `unsupported event '${ev}'` };
}

/** Deduplicating file-backed queue sink fallback (used when no SQLite store is injected). */
function createFallbackFileStore(home: string): WebhookEnqueueStore {
  const queueFile = join(home, ".shipwright", "webhook-work-queue.json");
  return {
    enqueue(item) {
      let existing: Array<{ workId: string; dedupeKey: string; runId: string; pool: string; payload: unknown }> = [];
      if (existsSync(queueFile)) {
        try {
          const parsed = JSON.parse(readFileSync(queueFile, "utf8"));
          if (Array.isArray(parsed)) existing = parsed;
        } catch {
          existing = [];
        }
      }
      const dup = existing.find((e) => e.dedupeKey === item.dedupeKey || e.runId === item.runId);
      if (dup) return { status: "deduplicated", workId: dup.workId };
      const workId = `wh-${randomUUID().slice(0, 12)}`;
      existing.push({ workId, dedupeKey: item.dedupeKey, runId: item.runId, pool: item.pool, payload: item.payload });
      mkdirSync(dirname(queueFile), { recursive: true });
      writeFileSync(queueFile, JSON.stringify(existing, null, 2));
      return { status: "enqueued", workId };
    },
  };
}

function appendWebhookAudit(home: string, record: Readonly<Record<string, unknown>>): void {
  const eventsPath = join(home, ".shipwright", "events.jsonl");
  mkdirSync(dirname(eventsPath), { recursive: true });
  appendFileSync(eventsPath, `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`);
}

function parseWebhookJsonObject(rawBody: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(rawBody);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Handles `POST /api/webhook/github` with fail-closed HMAC-SHA256 verification and idempotent enqueue. */
export function ingestGitHubWebhook(input: GitHubWebhookRequestInput): GitHubWebhookHttpResult {
  const env = input.env ?? process.env;
  const secret = resolveWebhookSecret(input.home, env);
  if (!secret) return { status: 401, body: { error: "Webhook secret is not configured (fail closed)" } };
  if (!verifyGitHubWebhookSignature(input.rawBody, input.signature, secret)) {
    return { status: 401, body: { error: "Invalid X-Hub-Signature-256 HMAC signature" } };
  }
  const payload = parseWebhookJsonObject(input.rawBody);
  if (!payload) return { status: 400, body: { error: "Webhook body must be a valid JSON object" } };
  const watchLabel = env.SHIPWRIGHT_WATCH_LABEL?.trim() || "shipwright";
  const plan = planWebhookWorkItem(input.eventType, input.deliveryId, payload, watchLabel);
  if (plan.kind === "ping") return { status: 200, body: { ok: true, status: "pong", deliveryId: input.deliveryId } };
  if (plan.kind === "ignore" || !plan.item) {
    return { status: 200, body: { ok: true, status: "ignored", reason: plan.reason, deliveryId: input.deliveryId } };
  }
  const outcome = (input.store ?? createFallbackFileStore(input.home)).enqueue(plan.item);
  appendWebhookAudit(input.home, {
    type: "webhook.enqueued",
    status: outcome.status,
    workId: outcome.workId,
    pool: plan.item.pool,
    runId: plan.item.runId,
    deliveryId: input.deliveryId,
    event: input.eventType,
  });
  return {
    status: outcome.status === "enqueued" ? 202 : 200,
    body: {
      ok: true,
      status: outcome.status,
      workId: outcome.workId,
      pool: plan.item.pool,
      runId: plan.item.runId,
      deliveryId: input.deliveryId,
    },
  };
}
