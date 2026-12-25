import { expect, test } from "bun:test";
import type { DaemonEvent } from "./daemon-metrics";
import { qualityDrop } from "./quality-drop";

const limits = { degradationWindow: 4, cfrThreshold: 30, successThreshold: 50 };
const reap = (issue: number, result: string, decision?: string): DaemonEvent => ({
  type: "daemon.reap",
  ...{ issue, result, decision },
});

test("counts the last finished issues only: no retries and no runs that wait for a person", () => {
  const good = [1, 2, 3].map((n) => reap(n, "success"));
  const noise = [reap(4, "failure", "retry"), reap(4, "waiting"), reap(4, "stopped")];
  expect(qualityDrop([...good, ...noise], limits)).toBeNull();
  expect(qualityDrop([...good, ...noise, reap(4, "failure", "escalate")], limits)).toBeNull();
  const worse = [reap(8, "failure", "escalate"), ...good, reap(4, "failure"), reap(5, "failure")];
  expect(qualityDrop(worse, limits)).toEqual({
    failedPct: 50,
    successPct: 50,
    why: "2 of the last 4 issues failed (#4, #5)",
  });
});
