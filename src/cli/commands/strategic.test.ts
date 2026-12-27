import { expect, test } from "bun:test";
import type { IssueSummary } from "../../contexts/orchestration";
import type { BacklogPort } from "../../contexts/planning";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createFakeDaemonPorts } from "../../testing/fake-daemon-ports";
import { fakeSafetyPorts, fixedIssues } from "../../testing/fake-safety-ports";
import { FakeSplitPort } from "../../testing/fake-split-port";
import { fakeWorkspace } from "../../testing/fake-workspace";
import { strategicCommand } from "./strategic";

const IDEA = { title: "Round totals", strategy: "P1", problem: "Ten digits.", files: ["calc.ts"] };

async function fileWith(open: readonly IssueSummary[]) {
  const split = new FakeSplitPort();
  const recorded: string[] = [];
  const backlog = {
    agent: {
      decide: async () => ok({ value: { proposals: [{ ...IDEA, acceptance: ["0.3"] }] } }),
    },
    listOpenIssues: async () => ok([]),
    recordEvent: async (type: string) => void recorded.push(type),
  } as unknown as BacklogPort;
  const { ws } = fakeWorkspace({
    files: { "/repo/STRATEGY.md": "P1" },
    answer: () => ({ stdout: "calc.ts" }),
  });
  const safety = fakeSafetyPorts({ issues: fixedIssues(ok(open)) });
  const daemon = createFakeDaemonPorts({ safety }).ports;
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, undefined, {
    workspace: ws,
    backlog,
    split,
    daemon,
  });
  expect(await strategicCommand.run(["run", "--file"], ctx)).toBe(0);
  return { said: io.outLines.join("\n"), issues: [...split.issues.values()], recorded };
}
const strategic = (number: number, title: string): IssueSummary => ({
  ...{ number, title, labels: ["strategic"] },
});

test("a filed proposal is labelled strategic only, so nothing builds it", async () => {
  const { issues } = await fileWith([]);
  expect(issues.map((i) => [i.title, i.labels])).toEqual([["Round totals", ["strategic"]]]);
});

test("the intake gate refuses an open title and a seventh open proposal", async () => {
  const twice = await fileWith([strategic(8, "Round totals")]);
  expect(twice.said).toContain("not filed: #8 is already open for it");
  const six = Array.from({ length: 6 }, (_, i) => strategic(i + 1, `Idea ${i}`));
  const full = await fileWith(six);
  expect(full.said).toContain("not filed: 6 strategic issues are open already");
  expect([...twice.issues, ...full.issues]).toEqual([]);
  expect(full.recorded).toContain("strategic.issue_refused");
});
