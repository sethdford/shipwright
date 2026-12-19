import { describe, expect, it } from "bun:test";
import type { NewWorkItem, WorkQueue } from "../../../shared/kernel/durability";
import { err, ok } from "../../../shared/kernel/result";
import { enqueueGitHubEvent } from "./enqueue-github-event";

function createMemoryQueue(): WorkQueue {
  const openDedupe = new Set<string>();
  let seq = 0;
  return {
    async enqueue(item: NewWorkItem) {
      if (openDedupe.has(item.dedupeKey)) {
        return err({ kind: "duplicate", message: "duplicate dedupeKey" });
      }
      openDedupe.add(item.dedupeKey);
      return ok(`w-${++seq}`);
    },
    async claim() {
      return ok(null);
    },
    async heartbeat() {
      return err({ kind: "not_found", message: "unused" });
    },
    async complete() {
      return ok(undefined);
    },
    async outcome() {
      return ok(null);
    },
  };
}

describe("enqueueGitHubEvent (#8825)", () => {
  it("enqueues a matching GitHub issue once and deduplicates webhook retries idempotently", async () => {
    const queue = createMemoryQueue();
    const input = {
      eventType: "issues",
      deliveryId: "deliv-99",
      payload: {
        action: "labeled",
        repository: { full_name: "sethdford/shipwright" },
        label: { name: "shipwright" },
        issue: {
          number: 42,
          title: "Event-driven intake",
          state: "open",
          labels: [{ name: "shipwright" }],
        },
      },
    };
    const first = await enqueueGitHubEvent(input, queue);
    expect(first.status).toBe("enqueued");
    if (first.status === "enqueued") {
      expect(first.workId).toBe("w-1");
      expect(first.runId).toBe("issue-42");
    }
    const retry = await enqueueGitHubEvent(input, queue);
    expect(retry.status).toBe("deduplicated");
  });
});
