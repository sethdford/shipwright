import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import type { WebhookSummary } from "../domain/webhook";
import { runWebhook, type WakeDaemon } from "./webhook";

const LABELED = JSON.stringify({ action: "labeled", issue: { number: 5 }, label: { name: "go" } });
const SECRET = "/home/.shipwright/webhook-secret";

function world(wake: WakeDaemon = async () => ok(true), options = {}) {
  const w = fakeWorkspace(options);
  const seen: WebhookSummary[] = [];
  const note: WakeDaemon = (event) => {
    seen.push(event);
    return wake(event);
  };
  const run = (...args: string[]) => runWebhook(args, w.ws, note, w.io);
  return { ...w, run, seen };
}

describe("webhook", () => {
  test("an event that may bring work wakes the daemon", async () => {
    const w = world();
    expect(await w.run("process", "issues", LABELED)).toBe(0);
    expect(w.output()).toBe("Woke the daemon for issues.labeled");
    expect(w.seen).toMatchObject([{ issue: 5, label: "go" }]);
  });

  test("it says so when no daemon runs, and fails when the daemon cannot be told", async () => {
    const none = world(async () => ok(false));
    expect(await none.run("process", "issues", LABELED)).toBe(0);
    expect(none.output()).toContain("no daemon runs");
    const broken = world(async () => err({ kind: "failed", message: "disk full" }));
    expect(await broken.run("process", "issues", LABELED)).toBe(1);
    expect(broken.errors()).toContain("disk full");
  });

  test("other events are ignored, and nonsense is refused", async () => {
    const w = world();
    expect(await w.run("process", "ping", '{"zen":"z"}')).toBe(0);
    expect(w.output()).toBe("Ignored ping: it brings no new work");
    expect(await w.run("process", "issues", "nope")).toBe(1);
    expect(await w.run("process", "issues")).toBe(1);
    expect(await w.run("listen")).toBe(1);
    expect(w.seen).toEqual([]);
  });

  test("the secret is made once, and again only when asked", async () => {
    const w = world();
    await w.run("secret");
    const first = w.output();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    await w.run("secret", "show");
    expect(w.output()).toBe(first);
    await w.run("secret", "regenerate");
    expect(w.files.get(SECRET)?.trim()).not.toBe(first);
  });

  test("a flag after secret is refused like any other unknown word", async () => {
    const w = world();
    expect(await w.run("secret", "--help")).toBe(1);
    expect(w.errors()).toContain("<show|regenerate>");
    expect(w.output()).toBe("");
    expect(w.files.has(SECRET)).toBe(false);
  });

  test("status and logs show the secret's state and the events", async () => {
    const empty = world();
    await empty.run("status");
    expect(empty.output()).toContain("NOT set");
    await empty.run("logs");
    expect(empty.output()).toBe("No webhook events yet.");
    const event = { type: "webhook.received", ts: "T1", ts_epoch: 0, event: "issues" };
    const events = [{ ...event, action: "labeled", issue: 5, label: "go" }];
    const w = world(undefined, { events, files: { [SECRET]: "s\n" } });
    await w.run("status");
    expect(w.output()).toMatch(/Secret: +set\nLast: +T1 {2}issues\.labeled {2}#5 {2}go/);
    await w.run("logs");
    expect(w.output()).toBe("T1  issues.labeled  #5  go");
  });
});
