import {
  ingestGitHubWebhook,
  resolveWebhookSecret,
  type WebhookHandler,
} from "../services/github-webhook-ingest.js";

/** GitHub signs its events instead of signing in, so server.ts asks this before the login page. */
export async function handleGitHubWebhookRoute(
  req: Request,
  pathname: string,
  deps: { readonly home: string; readonly processWebhook: WebhookHandler },
): Promise<Response | null> {
  if (req.method !== "POST" || pathname !== "/api/webhook/github") return null;
  const { status, body } = await ingestGitHubWebhook(
    {
      rawBody: await req.text(),
      eventType: req.headers.get("x-github-event") ?? "",
      signature: req.headers.get("x-hub-signature-256") ?? "",
    },
    resolveWebhookSecret(deps.home),
    deps.processWebhook,
  );
  return Response.json(body, { status });
}
