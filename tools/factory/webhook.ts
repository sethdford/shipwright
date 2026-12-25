/** GitHub tells the dashboard about a new issue while the daemon sleeps until its next poll. */
import { createHmac } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { FEATURES, issueFor } from "./engineer";
import { SHIPWRIGHT, type World } from "./world";

/** Far longer than a webhook takes, so that only the webhook can explain a quick start. */
export const LONG_POLL_S = 60;
const SOON_MS = 20_000;

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function printed(w: World, ...args: string[]): Promise<string> {
  return (await new Response(w.shipwright(...args).stdout).text()).trim();
}

async function until(holds: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await holds()) return true;
    await Bun.sleep(200);
  }
  return false;
}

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
  const up = () =>
    fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
  if (!(await until(up, 30_000))) return ["the dashboard did not start"];
  const polled = async () => /Last poll:? +\d{4}/i.test(await printed(w, "daemon", "status"));
  if (!(await until(polled, 30_000))) return ["the daemon never looked at GitHub"];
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

export async function issueByWebhook(w: World, over: () => boolean): Promise<readonly string[]> {
  const port = await freePort();
  const server = join(SHIPWRIGHT, "dashboard", "server.ts");
  const dashboard = w.command(["bun", server, String(port)], w.work);
  try {
    const problems = await fileAnIssue(w, `http://127.0.0.1:${port}`);
    while (problems.length === 0 && !over()) await Bun.sleep(500);
    return problems;
  } finally {
    dashboard.kill();
    await dashboard.exited;
  }
}
