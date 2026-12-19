import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ingestGitHubWebhook, verifyGitHubWebhookSignature } from "./github-webhook-ingest.js";

let tempHome: string | undefined;

afterEach(() => {
  if (tempHome) rmSync(tempHome, { recursive: true, force: true });
  tempHome = undefined;
});

function sign(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

describe("github-webhook-ingest (#8825)", () => {
  it("fails closed with 401 when webhook secret is absent or signature is invalid", () => {
    tempHome = mkdtempSync(join(tmpdir(), "sw-wh-"));
    const body = JSON.stringify({ action: "labeled" });
    const noSecret = ingestGitHubWebhook({
      home: tempHome,
      rawBody: body,
      eventType: "issues",
      deliveryId: "d-1",
      signature: sign(body, "s"),
      env: {},
    });
    expect(noSecret.status).toBe(401);

    const badSig = ingestGitHubWebhook({
      home: tempHome,
      rawBody: body,
      eventType: "issues",
      deliveryId: "d-2",
      signature: "sha256=deadbeef",
      env: { SHIPWRIGHT_WEBHOOK_SECRET: "top-secret" },
    });
    expect(badSig.status).toBe(401);
    expect(verifyGitHubWebhookSignature(body, sign(body, "top-secret"), "top-secret")).toBe(true);
  });

  it("enqueues labeled issues idempotently and deduplicates retries", () => {
    tempHome = mkdtempSync(join(tmpdir(), "sw-wh-"));
    mkdirSync(join(tempHome, ".shipwright"), { recursive: true });
    const secret = "webhook-hmac-secret-123";
    const body = JSON.stringify({
      action: "labeled",
      repository: { full_name: "sethdford/shipwright" },
      label: { name: "shipwright" },
      issue: { number: 8825, title: "Event-driven intake", state: "open", labels: [{ name: "shipwright" }] },
    });
    const sig = sign(body, secret);
    const first = ingestGitHubWebhook({
      home: tempHome,
      rawBody: body,
      eventType: "issues",
      deliveryId: "deliv-1",
      signature: sig,
      env: { SHIPWRIGHT_WEBHOOK_SECRET: secret },
    });
    expect(first.status).toBe(202);
    expect(first.body.status).toBe("enqueued");
    expect(first.body.runId).toBe("issue-8825");

    const retry = ingestGitHubWebhook({
      home: tempHome,
      rawBody: body,
      eventType: "issues",
      deliveryId: "deliv-2",
      signature: sig,
      env: { SHIPWRIGHT_WEBHOOK_SECRET: secret },
    });
    expect(retry.status).toBe(200);
    expect(retry.body.status).toBe("deduplicated");

    const events = readFileSync(join(tempHome, ".shipwright", "events.jsonl"), "utf8");
    expect(events).toContain("webhook.enqueued");
  });
});
