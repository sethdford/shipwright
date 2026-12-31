import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runHeartbeat } from "./heartbeat";

describe("heartbeat job id messages", () => {
  test.each([
    ["write", "write <job-id> [options]"],
    ["check", "check <job-id> [--timeout <secs>]"],
    ["clear", "clear <job-id>"],
  ])("%s with no id prints its usage; a bad id is told the rule", async (command, usage) => {
    const none = fakeWorkspace();
    expect(await runHeartbeat([command], none.ws, none.io)).toBe(1);
    expect(none.errors()).toContain(`Usage: shipwright heartbeat ${usage}`);
    const bad = fakeWorkspace();
    expect(await runHeartbeat([command, "../z"], bad.ws, bad.io)).toBe(1);
    expect(bad.errors()).toContain(`with no leading dot, got "../z"`);
  });
});
