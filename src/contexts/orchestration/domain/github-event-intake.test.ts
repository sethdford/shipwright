import { describe, expect, it } from "bun:test";
import {
  DAEMON_CI_FIX_POOL,
  DAEMON_WEBHOOK_POOL,
  planGitHubEventIntake,
} from "./github-event-intake";

describe("planGitHubEventIntake (#8825)", () => {
  it("acknowledges ping events without enqueueing", () => {
    const res = planGitHubEventIntake({ eventType: "ping", deliveryId: "d-1", payload: {} });
    expect(res.action).toBe("ping");
  });

  it("enqueues labeled issues matching the watch label using daemon:issues dedupe contract", () => {
    const res = planGitHubEventIntake({
      eventType: "issues",
      deliveryId: "deliv-42",
      payload: {
        action: "labeled",
        repository: { full_name: "sethdford/shipwright" },
        label: { name: "shipwright" },
        issue: {
          number: 9010,
          title: "Fix latency\nwith newline",
          state: "open",
          labels: [{ name: "shipwright" }, { name: "P0" }],
        },
      },
    });
    expect(res.action).toBe("enqueue");
    if (res.action === "enqueue") {
      expect(res.item.pool).toBe(DAEMON_WEBHOOK_POOL);
      expect(res.item.runId).toBe("issue-9010");
      expect(res.item.dedupeKey).toBe("issue:9010:attempt:0");
      expect(res.item.payload.priorityLane).toBe(true);
      expect(res.item.payload.title).toBe("Fix latency with newline");
      expect(res.item.payload.source).toBe("github_webhook");
    }
  });

  it("ignores issues labeled with unrelated labels or closed issues", () => {
    const other = planGitHubEventIntake({
      eventType: "issues",
      deliveryId: "d-2",
      payload: {
        action: "labeled",
        label: { name: "documentation" },
        issue: { number: 12, title: "Docs", state: "open", labels: [{ name: "documentation" }] },
      },
    });
    expect(other.action).toBe("ignore");

    const closed = planGitHubEventIntake({
      eventType: "issues",
      deliveryId: "d-3",
      payload: {
        action: "labeled",
        label: { name: "shipwright" },
        issue: { number: 13, title: "Old", state: "closed", labels: [{ name: "shipwright" }] },
      },
    });
    expect(closed.action).toBe("ignore");
  });

  it("enqueues failed completed workflow_run events into daemon:ci-fix", () => {
    const res = planGitHubEventIntake({
      eventType: "workflow_run",
      deliveryId: "d-4",
      payload: {
        action: "completed",
        repository: { full_name: "sethdford/shipwright" },
        workflow_run: {
          id: 50512345,
          name: "TypeScript check",
          conclusion: "failure",
          head_branch: "main",
          head_sha: "abc1234",
        },
      },
    });
    expect(res.action).toBe("enqueue");
    if (res.action === "enqueue") {
      expect(res.item.pool).toBe(DAEMON_CI_FIX_POOL);
      expect(res.item.runId).toBe("ci-run-50512345");
      expect(res.item.dedupeKey).toBe("workflow_run:50512345:failure");
    }
  });
});
