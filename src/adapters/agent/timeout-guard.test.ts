import { expect, test } from "bun:test";
import { allAgentGuards, armGuard, type GuardTimers } from "./timeout-guard";

const manualTimers = (): GuardTimers & { fire: () => void } => {
  let fn: (() => void) | undefined;
  return {
    setTimeout: (f) => {
      fn = f;
      return 1;
    },
    clearTimeout: () => {
      fn = undefined;
    },
    fire: () => fn?.(),
  };
};

test("the stall report lists an agent call while it runs, and says when it ignores its stop", () => {
  const timers = manualTimers();
  const guard = armGuard(600_000, undefined, timers);
  const line = () =>
    allAgentGuards.describeRunning(Date.now() + 180_000).find((l) => l.includes("limit 10 min"));
  expect(line()).toBe("agent call, 3 min (limit 10 min)");
  timers.fire();
  expect(line()).toBe("agent call, 3 min (limit 10 min); told to stop but has not returned");
  guard.dispose();
  expect(line()).toBeUndefined();
});
