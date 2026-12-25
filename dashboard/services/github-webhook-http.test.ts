// @vitest-environment node
// GitHub's webhook against a real dashboard with sign-in on, down to the real command: GitHub has
// no session, so the login page must not stand in its way.
import { type ChildProcess, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const SECRET = "s".repeat(64);
const home = mkdtempSync(join(tmpdir(), "sw-webhook-http-"));
let server: ChildProcess | undefined;
let base = "";

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const isUp = () => fetch(`${base}/api/health`).then((res) => res.ok, () => false);

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn("bun", [join(__dirname, "..", "server.ts")], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      SHIPWRIGHT_DASHBOARD_PORT: String(port),
      SHIPWRIGHT_WEBHOOK_SECRET: SECRET,
      GITHUB_CLIENT_ID: "id",
      GITHUB_CLIENT_SECRET: "secret",
      DASHBOARD_REPO: "acme/calc",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 200 && !(await isUp()); i++) await new Promise((r) => setTimeout(r, 100));
}, 30_000);

afterAll(() => {
  server?.kill("SIGKILL");
  rmSync(home, { recursive: true, force: true });
});

function deliver(data: unknown, secret = SECRET): Promise<Response> {
  const body = JSON.stringify(data);
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  return fetch(`${base}/api/webhook/github`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/json",
      "X-GitHub-Event": "issues",
      "X-Hub-Signature-256": signature,
    },
    body,
  });
}

it("takes a signed event without a session, and nothing else", async () => {
  const labeled = { action: "labeled", issue: { number: 7 }, label: { name: "shipwright" } };
  const res = await deliver(labeled);
  expect(res.status).toBe(202);
  expect((await res.json()).message).toMatch(/^Noted issues\.labeled, but no daemon runs/);
  expect((await deliver(labeled, "wrong")).status).toBe(401);
  const page = await fetch(`${base}/api/status`, { redirect: "manual" });
  expect(page.status).toBe(302);
}, 30_000);
