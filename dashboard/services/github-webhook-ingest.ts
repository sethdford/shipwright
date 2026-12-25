import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Hands one event to `shipwright webhook process`, and resolves with what it says. */
export type WebhookHandler = (event: string, payload: string) => Promise<string>;

export interface GitHubWebhookRequest {
  readonly rawBody: string;
  readonly eventType: string;
  readonly signature: string;
}

export interface GitHubWebhookAnswer {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

/** Constant-time check of GitHub's `X-Hub-Signature-256` header. */
export function verifyGitHubWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
): boolean {
  const hex = /^sha256=([a-f0-9]{64})$/i.exec(signatureHeader.trim())?.[1];
  if (!secret || !hex) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  return timingSafeEqual(Buffer.from(hex, "hex"), expected);
}

/** The secret from the environment, else from `~/.shipwright/webhook-secret`. */
export function resolveWebhookSecret(
  home: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const fromEnv = env.SHIPWRIGHT_WEBHOOK_SECRET?.trim();
  if (fromEnv) return fromEnv;
  try {
    return readFileSync(join(home, ".shipwright", "webhook-secret"), "utf8").trim();
  } catch {
    return "";
  }
}

type Fields = Readonly<Record<string, unknown>>;

const pick = (value: unknown, name: string): Fields | undefined =>
  value && typeof value === "object" ? { [name]: (value as Fields)[name] } : undefined;

/** Only what the command reads: GitHub sends up to 25 MB, more than an argument can hold. */
function essence(rawBody: string): string | null {
  let data: unknown;
  try {
    data = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { action, issue, pull_request, label, repository } = data as Fields;
  return JSON.stringify({
    action,
    issue: pick(issue, "number"),
    pull_request: pick(pull_request, "number"),
    label: pick(label, "name"),
    repository: pick(repository, "full_name"),
  });
}

/** `POST /api/webhook/github`: nothing happens without a valid signature. */
export async function ingestGitHubWebhook(
  request: GitHubWebhookRequest,
  secret: string,
  handle: WebhookHandler,
): Promise<GitHubWebhookAnswer> {
  if (!secret) return { status: 401, body: { error: "Webhook secret is not configured" } };
  if (!verifyGitHubWebhookSignature(request.rawBody, request.signature, secret)) {
    return { status: 401, body: { error: "Invalid X-Hub-Signature-256 HMAC signature" } };
  }
  const payload = essence(request.rawBody);
  if (payload === null || !/^[a-z_]{1,64}$/.test(request.eventType)) {
    return { status: 400, body: { error: "Webhook needs an event name and a JSON object" } };
  }
  try {
    return { status: 202, body: { ok: true, message: await handle(request.eventType, payload) } };
  } catch (error) {
    // GitHub lists the delivery as failed, so that a person can see it and send it again.
    return { status: 502, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}
