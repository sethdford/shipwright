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

describe("heartbeat job id characters", () => {
  const dir = "/home/.shipwright/heartbeats";

  test.each(["a:b", "a$b"])("write, check and clear refuse %s", async (id) => {
    const path = `${dir}/${id}.json`;
    const beat = JSON.stringify({ updated_at: new Date(0).toISOString() });
    for (const command of ["write", "check", "clear"]) {
      const fake = fakeWorkspace({ files: { [path]: beat } });
      expect(await runHeartbeat([command, id], fake.ws, fake.io, 0)).not.toBe(0);
      expect(fake.errors()).toContain(id);
      expect([...fake.files]).toEqual([[path, beat]]);
    }
  });

  test("write takes an id that starts with a digit", async () => {
    const fake = fakeWorkspace();
    expect(await runHeartbeat(["write", "42", "--stage", "build"], fake.ws, fake.io)).toBe(0);
    expect([...fake.files.keys()]).toEqual([`${dir}/42.json`]);
  });
});
