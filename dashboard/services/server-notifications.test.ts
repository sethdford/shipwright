import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DaemonEvent } from "../types/index";
import { createNotificationService } from "./server-notifications";

let home: string;
let sent: string[];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sw-notify-"));
  sent = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const { event, issue } = JSON.parse(init.body) as { event: string; issue: number };
    sent.push(`${event} #${issue}`);
    return new Response();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
});

const ended = (issue: number, result = "success"): DaemonEvent => ({
  type: "pipeline.completed", ts: `2026-12-24T00:00:0${issue}Z`, issue, result,
});

function service(events: () => DaemonEvent[], refresh = vi.fn(async () => {}), readAlerts = () => [] as object[]) {
  const notifier = createNotificationService({
    home, readAlerts: readAlerts as never, readEvents: events, refresh, readFileOr: (file) => readFileSync(file, "utf8"),
  });
  return { notifier, refresh };
}

it("tells of each new run once, not of old ones, also when the list of events is full", async () => {
  let events = [ended(1), ended(2)];
  const { notifier } = service(() => events);
  notifier.saveNotificationConfig({ enabled: true, webhooks: [{ url: "https://x.test", events: ["all"] }] });
  await notifier.lookForNews();
  expect(sent).toEqual([]);
  // A full list stays as long as it was: the oldest event leaves when a new one comes.
  events = [ended(2), ended(3, "failure")];
  await notifier.lookForNews();
  await notifier.lookForNews();
  await vi.waitFor(() => expect(sent).toEqual(["pipeline.failed #3"]));
});

it("does not ask for the runs while nobody wants to be told", async () => {
  const { notifier, refresh } = service(() => []);
  await notifier.lookForNews();
  expect(refresh).not.toHaveBeenCalled();
});

it("tells when a run waits for a person, and tells an alert again only after it was over", async () => {
  let events: DaemonEvent[] = [];
  let alerts: object[] = [];
  const { notifier } = service(() => events, undefined, () => alerts);
  notifier.saveNotificationConfig({ enabled: true, webhooks: [{ url: "https://x.test", events: ["pipeline.waiting", "alert"] }] });
  const stuck = { type: "stuck_pipeline", severity: "warning", message: "No stage change", issue: 5 };
  const look = async (now: object[]) => { alerts = now; await notifier.lookForNews(); };
  await look([]);
  events = [{ type: "stage.gate_waiting", ts: "2026-12-24T00:00:00Z", issue: 4, stage: "merge" }];
  await look([stuck]);
  await look([stuck]);
  await vi.waitFor(() => expect(sent).toEqual(["pipeline.waiting #4", "alert #5"]));
  await look([]);
  await look([stuck]);
  await vi.waitFor(() => expect(sent).toEqual(["pipeline.waiting #4", "alert #5", "alert #5"]));
});
