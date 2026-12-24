import { describe, expect, test } from "bun:test";
import { SPLIT_LABELS } from "../../contexts/planning";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import type { RunEvent } from "../../shared/kernel/run-history";
import { FakeProcessRunner, type ScriptedCall } from "../../testing/fake-process-runner";
import { fakeSafetyPorts } from "../../testing/fake-safety-ports";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { GhGithubWriter } from "./gh-github-writer";
import { GhSplitPort, type SplitPortParts, toRunCosts } from "./gh-split-port";

const out = (stdout = ""): ScriptedCall["result"] => ({ exitCode: 0, stdout, stderr: "" });
const refused: ScriptedCall["result"] = { exitCode: 1, stdout: "", stderr: "HTTP 403" };
const row = (number: number, over: object = {}) => ({
  number,
  title: `t${number}`,
  body: null,
  state: "OPEN",
  stateReason: "",
  labels: [{ name: "split:piece" }],
  ...over,
});

function port(script: ScriptedCall[], issues: Parameters<typeof fakeSafetyPorts>[0] = {}) {
  const runner = new FakeProcessRunner(script);
  const durability = createInMemoryDurability(Date.now);
  const writer = new GhGithubWriter(runner, durability.sideEffects, {}, async () => {});
  const safety = () => fakeSafetyPorts(issues);
  return {
    runner,
    port: new GhSplitPort({
      runner,
      durability,
      writer,
      safety,
      events: async () => [],
      botLogin: undefined,
    }),
  };
}

/** The port on a writer that only notes what it is asked to write. */
function writing(answer: Result<unknown, AdapterError> = ok({ issue: 41 })) {
  const calls: unknown[][] = [];
  const keys: string[] = [];
  const note =
    (name: string) =>
    async (_fence: unknown, key: string, ...args: unknown[]) => {
      calls.push([name, ...args]);
      keys.push(key);
      return answer;
    };
  const names = ["createPatrolIssue", "updateIssueLabels", "commentOnIssue", "closeIssue"];
  const writer = Object.fromEntries([...names, "ensureLabel"].map((n) => [n, note(n)]));
  const parts = {
    runner: new FakeProcessRunner([]),
    durability: createInMemoryDurability(Date.now),
    writer: writer as unknown as SplitPortParts["writer"],
    safety: () => fakeSafetyPorts({}),
    events: async () => [],
    botLogin: undefined,
  };
  return { port: new GhSplitPort(parts), calls, keys };
}

describe("GhSplitPort", () => {
  test("tells an issue that was done from one that was only closed", async () => {
    const rows = [
      row(1),
      row(2, { state: "CLOSED", stateReason: "COMPLETED", body: "b" }),
      row(3, { state: "CLOSED", stateReason: "NOT_PLANNED" }),
    ];
    const { port: p } = port([
      { prefix: ["gh", "issue", "list"], result: out(JSON.stringify(rows)) },
      { prefix: ["gh", "issue", "view", "2"], result: out(JSON.stringify(rows[1])) },
    ]);
    const all = await p.labelled("split:piece");
    expect(all.ok && all.value.map((i) => [i.open, i.completed, i.body])).toEqual([
      [true, false, ""],
      [false, true, "b"],
      [false, false, ""],
    ]);
    expect(await p.issue(2)).toMatchObject({ ok: true, value: { labels: ["split:piece"] } });
  });

  test("a list that may be cut short is an error", async () => {
    const rows = JSON.stringify(Array.from({ length: 1000 }, (_, i) => row(i + 1)));
    const { port: p } = port([{ prefix: ["gh", "issue", "list"], result: out(rows) }]);
    expect((await p.labelled("split:piece")).ok).toBe(false);
  });

  test("counts only the runs that the bot itself announced", async () => {
    const mark = (id: number) => `Starting\n<!-- SHIPWRIGHT-RUN-ID: ${id} -->`;
    const comments = [
      { body: mark(11), login: "github-actions[bot]", type: "Bot" },
      { body: mark(12), login: "mallory", type: "User" },
      { body: "quoted <!-- SHIPWRIGHT-RUN-ID: 13 -->", login: "github-actions[bot]", type: "Bot" },
      { body: null, login: "github-actions[bot]", type: "Bot" },
    ];
    const lines = comments.map((c) => JSON.stringify(c)).join("\n");
    const { port: p } = port([{ prefix: ["gh", "api"], result: out(lines) }]);
    expect(await p.announcedRuns(5)).toEqual({ ok: true, value: ["11"] });
    const broken = port([{ prefix: ["gh", "api"], result: out("{}") }]);
    expect((await broken.port.announcedRuns(5)).ok).toBe(false);
    const down = port([{ prefix: ["gh", "api"], result: refused }]);
    expect((await down.port.announcedRuns(5)).ok).toBe(false);
  });

  test("creates, labels, comments and closes; the same step may be done again", async () => {
    const { port: p, calls, keys } = writing();
    expect(await p.createIssue("T", "B", ["split:piece"])).toEqual({ ok: true, value: 41 });
    expect((await p.relabel(41, ["a"], ["b"])).ok).toBe(true);
    expect((await p.relabel(41, ["a"], ["b"])).ok).toBe(true);
    expect((await p.comment(41, "hello")).ok).toBe(true);
    expect((await p.close(41, "bye")).ok).toBe(true);
    expect(calls).toEqual([
      ["createPatrolIssue", { title: "T", body: "B", labels: ["split:piece"] }],
      ["updateIssueLabels", 41, { add: ["a"], remove: ["b"] }],
      ["updateIssueLabels", 41, { add: ["a"], remove: ["b"] }],
      ["commentOnIssue", 41, "hello"],
      ["closeIssue", 41, "bye"],
    ]);
    expect(new Set(keys).size).toBe(5);
  });

  test("a write that GitHub refuses is told, and so is an issue without a number", async () => {
    const no = writing(err({ kind: "failed", message: "HTTP 403" })).port;
    const all = [
      no.createIssue("T", "B", []),
      no.relabel(1, [], []),
      no.comment(1, ""),
      no.close(1, ""),
    ];
    expect((await Promise.all(all)).map((r) => r.ok)).toEqual([false, false, false, false]);
    expect((await writing(ok({ issue: 0 })).port.createIssue("T", "B", [])).ok).toBe(false);
  });

  test("makes every label, and stops at the first refusal", async () => {
    const { port: p, calls } = writing();
    expect((await p.ensureLabels()).ok).toBe(true);
    expect(calls.map((c) => c[1])).toEqual(Object.values(SPLIT_LABELS));
    const no = writing(err({ kind: "failed", message: "HTTP 403" }));
    expect((await no.port.ensureLabels()).ok).toBe(false);
    expect(no.calls).toHaveLength(1);
  });

  test("the intake gate stops a title that is open already, and too many open pieces", async () => {
    const issue = (number: number, title: string) => ({ number, title, labels: ["split:piece"] });
    const twin = port([], { issues: { open: async () => ok([issue(4, "Do it")]) } });
    expect(await twin.port.refusedByIntake(["Do it"])).toMatchObject({
      value: expect.stringContaining("#4"),
    });
    const many = Array.from({ length: 23 }, (_, i) => issue(i + 1, `piece ${"x".repeat(i + 1)}`));
    const full = port([], { issues: { open: async () => ok(many) } });
    expect(await full.port.refusedByIntake(["one"])).toEqual({ ok: true, value: null });
    expect(await full.port.refusedByIntake(["one", "two"])).toMatchObject({
      value: expect.stringContaining("23 pieces"),
    });
  });
});

test("run costs come from ended and from waiting runs", () => {
  const event = (type: string, more: object) =>
    ({ type, ts: "", ts_epoch: 1, ...more }) as RunEvent;
  const costs = toRunCosts([
    event("pipeline.completed", { issue: 4, gh_run_id: "9", cost_usd: 1.5 }),
    event("pipeline.waiting", { issue: 4 }),
    event("stage.completed", { issue: 4, cost_usd: 1 }),
  ]);
  expect(costs).toEqual([
    { issue: 4, runId: "9", costUsd: 1.5, waiting: false },
    { issue: 4, runId: null, costUsd: null, waiting: true },
  ]);
});
