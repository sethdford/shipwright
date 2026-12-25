// @vitest-environment node
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ingestGitHubWebhook,
  resolveWebhookSecret,
  verifyGitHubWebhookSignature,
} from "./github-webhook-ingest.js";

const SECRET = "top-secret";
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;

function deliver(body: string, over: { signature?: string; eventType?: string; secret?: string } = {}) {
  const handled: [string, unknown][] = [];
  const request = { rawBody: body, eventType: "issues", signature: sign(body), ...over };
  const answer = ingestGitHubWebhook(request, over.secret ?? SECRET, async (event, payload) => {
    handled.push([event, JSON.parse(payload)]);
    return "Woke the daemon";
  });
  return answer.then((res) => ({ res, handled }));
}

const LABELED = JSON.stringify({
  action: "labeled",
  issue: { number: 7, body: "x".repeat(300_000) },
  label: { name: "shipwright", color: "fff" },
  repository: { full_name: "a/b", id: 1 },
});

describe("github-webhook-ingest", () => {
  it("refuses everything without a secret or with a wrong signature", async () => {
    for (const over of [{ secret: "" }, { signature: "sha256=dead" }, { signature: sign(LABELED, "no") }]) {
      const { res, handled } = await deliver(LABELED, over);
      expect(res.status).toBe(401);
      expect(handled).toEqual([]);
    }
    expect(verifyGitHubWebhookSignature("a", sign("a"), SECRET)).toBe(true);
    expect(verifyGitHubWebhookSignature("a", sign("a", ""), "")).toBe(false);
  });

  it("hands over only what the command reads", async () => {
    const { res, handled } = await deliver(LABELED);
    expect(res).toEqual({ status: 202, body: { ok: true, message: "Woke the daemon" } });
    const payload = {
      action: "labeled",
      issue: { number: 7 },
      label: { name: "shipwright" },
      repository: { full_name: "a/b" },
    };
    expect(handled).toEqual([["issues", payload]]);
  });

  it("refuses a body or an event name that GitHub would not send", async () => {
    for (const body of ["nope", "[]", "null"]) expect((await deliver(body)).res.status).toBe(400);
    expect((await deliver("{}", { eventType: "--help" })).res.status).toBe(400);
  });

  it("lets GitHub see that an event was not handled", async () => {
    const request = { rawBody: "{}", eventType: "issues", signature: sign("{}") };
    const res = await ingestGitHubWebhook(request, SECRET, () => Promise.reject(new Error("disk full")));
    expect(res).toEqual({ status: 502, body: { error: "disk full" } });
  });

  it("finds the secret in the environment, then in the file", () => {
    const home = mkdtempSync(join(tmpdir(), "sw-wh-"));
    try {
      expect(resolveWebhookSecret(home, {})).toBe("");
      mkdirSync(join(home, ".shipwright"));
      writeFileSync(join(home, ".shipwright", "webhook-secret"), "from-file\n");
      expect(resolveWebhookSecret(home, {})).toBe("from-file");
      expect(resolveWebhookSecret(home, { SHIPWRIGHT_WEBHOOK_SECRET: "env" })).toBe("env");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
