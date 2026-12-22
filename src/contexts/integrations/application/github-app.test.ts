import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import type { GithubAppPort } from "../ports";
import { runGithubApp } from "./github-app";

const FILE = "/home/.shipwright/github-app.json";
const CONFIG = { app_id: 7, installation_id: 9, private_key_path: "/key.pem", webhook_secret: "s" };
const event = (type: string, more: object) => ({
  type,
  ts: "2026-12-22T10:00:00Z",
  ts_epoch: 0,
  ...more,
});

function world(config: object | string | null, files: Record<string, string> = {}, env = {}) {
  const text = typeof config === "string" ? config : JSON.stringify(config);
  const asked: unknown[] = [];
  const app: GithubAppPort = {
    installationToken: async (who) => {
      asked.push(who);
      return who.privateKey === "PEM"
        ? ok("ghs_new")
        : err({ kind: "failed", message: "Bad credentials" });
    },
    signatureMatches: (body, signature, secret) => signature === `${secret}:${body}`,
  };
  const w = fakeWorkspace({
    env,
    files: { ...(config ? { [FILE]: text } : {}), ...files },
    events: [
      event("pipeline.started", {}),
      event("webhook.enqueued", { event: "issues", runId: "issue-4", status: "enqueued" }),
    ],
  });
  const run = (...args: string[]) => runGithubApp(args, w.ws, app, w.io);
  return { ...w, run, asked };
}

describe("github-app", () => {
  test("token asks GitHub with the app's own key and prints only the token", async () => {
    const w = world(CONFIG, { "/key.pem": "PEM" });
    expect(await w.run("token")).toBe(0);
    expect(w.output()).toBe("ghs_new");
    expect(w.asked).toEqual([{ appId: "7", installationId: "9", privateKey: "PEM" }]);
  });

  test("token says what is missing, and passes on GitHub's refusal", async () => {
    const cases: [ReturnType<typeof world>, string][] = [
      [world(null), "not configured"],
      [world("{"), "not configured"],
      [world({}), "(unset)"],
      [world(CONFIG), "Private key not found: /key.pem"],
      [world({ private_key_path: "/key.pem" }, { "/key.pem": "PEM" }), "app_id"],
      [world(CONFIG, { "/key.pem": "other" }), "Bad credentials"],
    ];
    for (const [w, reason] of cases) {
      expect(await w.run("token")).toBe(1);
      expect(w.errors()).toContain(reason);
      expect(w.output()).toBe("");
    }
  });

  test("verify accepts only the signature that belongs to the body", async () => {
    const w = world(CONFIG, { "/body": "hello" });
    expect(await w.run("verify", "/body", "s:hello")).toBe(0);
    expect(w.output()).toContain("verified");
    expect(await w.run("verify", "/body", "s:other")).toBe(1);
    expect(w.output()).toBe("");
    expect(await w.run("verify")).toBe(1);
    expect(await w.run("verify", "/gone", "s:hello")).toBe(1);
    expect(w.errors()).toContain("Could not read the webhook body: /gone");
  });

  test("the secret comes from where the dashboard finds it", async () => {
    const files = { "/body": "b", "/home/.shipwright/webhook-secret": "file\n" };
    expect(await world(CONFIG, files).run("verify", "/body", "file:b")).toBe(0);
    const env = { SHIPWRIGHT_WEBHOOK_SECRET: "env" };
    expect(await world(null, files, env).run("verify", "/body", "env:b")).toBe(0);
    const none = world(null, { "/body": "b" });
    expect(await none.run("verify", "/body", ":b")).toBe(1);
    expect(none.errors()).toContain("secret not configured");
  });

  test("events are the webhooks that the dashboard took in", async () => {
    const w = world(null);
    expect(await w.run("events")).toBe(0);
    expect(w.output()).toContain("2026-12-22T10:00:00Z  issues  issue-4  enqueued");
    const quiet = fakeWorkspace();
    const app = {} as GithubAppPort;
    expect(await runGithubApp(["events"], quiet.ws, app, quiet.io)).toBe(0);
    expect(quiet.output()).toContain("No webhook events");
  });

  test("status never shows the secret", async () => {
    const w = world({ ...CONFIG, webhook_secret: "hush" });
    expect(await w.run("status")).toBe(0);
    const said = w.output();
    expect(said).toContain("GitHub App ID: 7");
    expect(said).toContain("Webhook Secret: configured");
    expect(said).not.toContain("hush");
    const empty = world({});
    await empty.run("status");
    expect(empty.output()).toContain("Installation ID: unset");
    const none = world(null);
    expect(await none.run("status")).toBe(0);
    expect(none.output()).toContain("not configured");
  });

  test("manifest, help and an unknown word", async () => {
    const w = world(null);
    expect(await w.run("manifest", "calc", "https://calc.example/")).toBe(0);
    expect(w.output()).toContain('"url": "https://calc.example/api/webhook/github"');
    expect(await w.run()).toBe(0);
    expect(w.output()).toContain("COMMANDS");
    expect(await w.run("mint")).toBe(1);
  });
});
