import { expect, test } from "bun:test";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { logBlock } from "./daemon-escalate";
import { runDaemonStart } from "./daemon-start";

const issue = (number: number, ...labels: string[]) => ({
  ...{ number, title: `Task ${number}`, body: "", labels: ["shipwright", ...labels] },
});

async function started(config: Record<string, unknown>, issues: ReturnType<typeof issue>[]) {
  const { ports, controls } = createFakeDaemonPorts({ rawConfig: config });
  controls.openIssues = issues;
  // The run ends at the first wait, with every job still at work.
  ports.runtime.sleep = async () => {
    controls.shutdownFlag = true;
  };
  for (const { number } of issues) controls.pollResults.set(number, { state: "running" });
  const run = await runDaemonStart(ports, { noGithub: false, detach: false });
  expect(run).toMatchObject({ ok: true });
  return controls.spawned.map((s) => s.issue);
}

test("an urgent issue starts first, and when every slot is full it gets one of its own", async () => {
  const issues = [issue(1), issue(2), issue(3, "hotfix"), issue(4, "hotfix"), issue(5, "hotfix")];
  const lane = {
    max_parallel: 1,
    priority_lane: true,
    priority_lane_max: 1,
    priority_labels: "none",
  };
  expect(await started(lane, issues)).toEqual([3, 4]);
  expect(await started(lane, [issue(1), issue(2)])).toEqual([1]);
  expect(await started({ ...lane, priority_lane: false }, issues)).toEqual([1]);
});

test("the end of the log in a failure comment holds no secret, no marker and no way out", () => {
  const token = `ghp_${"a".repeat(30)}`;
  const block = logBlock(`first\n${token}\n\`\`\`\n<!-- SHIPWRIGHT-X -->\nlast\n`, 4);
  expect(block).not.toContain("first");
  expect(block).not.toContain(token);
  expect(block).not.toMatch(/<!--|SHIPWRIGHT-/);
  expect(block.match(/```/g)).toHaveLength(2);
  expect(block).toContain("last");
  expect(logBlock("text", 0)).toBe("");
  expect(DEFAULT_DAEMON_CONFIG.onFailure.commentLogLines).toBe(50);
});
