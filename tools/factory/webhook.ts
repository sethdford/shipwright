/** GitHub tells the dashboard about a new issue while the daemon sleeps until its next poll. */
import { createHmac } from "node:crypto";
import { printed, until, withDashboard } from "./dashboard";
import { FEATURES, issueFor } from "./engineer";
import type { World } from "./world";

/** Far longer than a webhook takes, so that only the webhook can explain a quick start. */
export const LONG_POLL_S = 60;
const SOON_MS = 20_000;

/** What GitHub sends when a person files an issue with a label. */
async function deliver(url: string, secret: string, issue: number): Promise<Response> {
  const body = JSON.stringify({
    action: "labeled",
    issue: { number: issue, state: "open" },
    label: { name: "shipwright" },
    repository: { full_name: "factory/calc" },
  });
  const headers = {
    "Content-Type": "application/json",
    "X-GitHub-Event": "issues",
    "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
  };
  return fetch(url, { method: "POST", headers, body });
}

async function fileAnIssue(w: World, base: string): Promise<readonly string[]> {
  const feature = FEATURES.find((f) => f.name === "reaches");
  if (!feature) return ["there is no feature to ask for"];
  const secret = await printed(w, "webhook", "secret");
  const filed = w.github.store.createIssue({ ...issueFor(feature), labels: ["shipwright"] });
  const answer = await deliver(`${base}/api/webhook/github`, secret, filed.number);
  const said = await answer.text();
  if (answer.status !== 202 || !said.includes("Woke the daemon")) {
    return [`the webhook was answered with ${answer.status}: ${said}`];
  }
  if (await until(() => w.calls.length > 0, SOON_MS)) return [];
  return [`${SOON_MS / 1000} s after the webhook, nothing had started`];
}

export const issueByWebhook = (w: World, over: () => boolean): Promise<readonly string[]> =>
  withDashboard(w, over, (base) => fileAnIssue(w, base));
