import { describe, expect, test } from "bun:test";
import type { DaemonPorts } from "../../../contexts/orchestration";
import { withDaemonLease } from "../../../contexts/orchestration";
import { err, ok } from "../../../shared/kernel/result";
import type { RunSummary } from "../../../shared/kernel/run-summary";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import type { OpenIssue } from "../domain/a2a-task";
import { runA2ATask } from "./a2a-task-cli";
import { type A2ATaskPorts, acceptTask, cancelTask, showTask } from "./a2a-tasks";

const TEXT = "# Add multiply\n\nIt returns a * b.";

function world(over: Partial<A2ATaskPorts> = {}) {
  const { ports, controls }: { ports: DaemonPorts; controls: { nowMs: number } } =
    createFakeDaemonPorts();
  const open: OpenIssue[] = [];
  const runs: RunSummary[] = [];
  const closed: number[] = [];
  const woken: number[] = [];
  const a2a: A2ATaskPorts = {
    journal: ports.durability.journal,
    now: () => controls.nowMs,
    runLimitUsd: 12,
    lease: (stream, act) => withDaemonLease(ports, stream, crypto.randomUUID(), act),
    watchLabel: async () => ok("go"),
    openIssues: async () => ok(open),
    duplicateOf: async (title) => ok(open.find((i) => i.title === title)?.number ?? null),
    writer: {
      createPatrolIssue: async (_fence, _key, { title, labels }) => {
        open.push({ number: open.length + 7, title, labels });
        return ok({ issue: open.length + 6, action: "created" });
      },
      closeIssue: async (_fence, _key, issue) => {
        closed.push(issue);
        return ok("done");
      },
    },
    runs: async () => runs,
    wake: async (issue) => {
      woken.push(issue);
      return ok(true);
    },
    ...over,
  };
  const run = (status: RunSummary["status"], more: Partial<RunSummary> = {}) => {
    const at = new Date(controls.nowMs + 1000).toISOString();
    const base = { id: "r", issue: "7", merged: false, stages: [], selfHealCycles: 0 };
    runs.push({ ...base, status, startedAt: at, lastTs: at, durationS: 0, costUsd: 0, ...more });
  };
  const state = async (id = "t1") => {
    const shown = await showTask(a2a, id);
    return shown.ok ? shown.value.state : shown.error.code;
  };
  return { a2a, open, closed, woken, run, state };
}

describe("a task of another agent", () => {
  test("becomes one labelled issue and wakes the daemon, also when it is sent twice", async () => {
    const w = world();
    const first = await acceptTask(w.a2a, { id: "t1", text: TEXT });
    const second = await acceptTask(w.a2a, { id: "t1", text: TEXT });
    expect(first).toMatchObject({ ok: true, value: { state: "submitted", inputText: TEXT } });
    expect(second).toEqual(first);
    expect(w.open).toEqual([{ number: 7, title: "Add multiply", labels: ["go"] }]);
    expect(w.woken).toEqual([7]);
    const other = await acceptTask(w.a2a, { id: "t1", text: "Something else" });
    expect(other).toMatchObject({ ok: false, error: { code: -32602 } });
  });

  test("is refused when it has no text, a bad id, too small a budget or a twin", async () => {
    const w = world();
    const refused = async (request: { id: string; text: string; budgetUsd?: number }) => {
      const answer = await acceptTask(w.a2a, request);
      return answer.ok ? "" : answer.error.message;
    };
    expect(await refused({ id: "t1", text: " " })).toContain("no text");
    expect(await refused({ id: "a b", text: TEXT })).toContain("task id");
    expect(await refused({ id: "t1", text: "x".repeat(20_001) })).toContain("longer");
    expect(await refused({ id: "t1", text: TEXT, budgetUsd: 2.5 })).toContain("up to $12");
    expect(w.open).toEqual([]);
    expect(await refused({ id: "t1", text: TEXT, budgetUsd: 12 })).toBe("");
    expect(await refused({ id: "t2", text: TEXT })).toBe("issue #7 already asks for this");
    for (let i = 0; i < 9; i++) expect(await refused({ id: `n${i}`, text: `Add ${i}` })).toBe("");
    expect(await refused({ id: "n9", text: "Add 9" })).toContain("10 tasks");
  });

  test("shows what its run does, and tells the pull request", async () => {
    const w = world();
    await acceptTask(w.a2a, { id: "t1", text: TEXT });
    expect(await w.state()).toBe("submitted");
    expect(await w.state("t9")).toBe(-32001);
    // A run of another repository's issue 7, from before the task.
    w.run("success", { startedAt: "2020-01-01T00:00:00Z" });
    expect(await w.state()).toBe("submitted");
    w.run("running");
    expect(await w.state()).toBe("working");
    w.run("waiting", { lastStage: "merge" });
    expect(await w.state()).toBe("input-required");
    w.run("failure");
    expect(await w.state()).toBe("working");
    w.open[0] = { number: 7, title: "Add multiply", labels: ["pipeline/failed"] };
    expect(await w.state()).toBe("failed");
    w.run("success", { prUrl: "https://github.com/a/b/pull/8" });
    const done = await showTask(w.a2a, "t1");
    expect(done).toMatchObject({
      value: { state: "completed", artifacts: [{ data: { number: 7 } }, { name: "pull-request" }] },
    });
  });

  test("is canceled before a run begins, and not after", async () => {
    const w = world();
    await acceptTask(w.a2a, { id: "t1", text: TEXT });
    expect(await cancelTask(w.a2a, "t1")).toMatchObject({ value: { state: "canceled" } });
    expect(await cancelTask(w.a2a, "t1")).toMatchObject({ value: { state: "canceled" } });
    expect(await w.state()).toBe("canceled");
    expect(w.closed).toEqual([7]);
    expect(await cancelTask(w.a2a, "t9")).toMatchObject({ error: { code: -32001 } });

    const late = world();
    await acceptTask(late.a2a, { id: "t1", text: TEXT });
    late.run("running");
    expect(await cancelTask(late.a2a, "t1")).toMatchObject({ error: { code: -32002 } });
    expect(late.closed).toEqual([]);
  });

  test("whose issue a person closed or unlabelled is canceled", async () => {
    const w = world();
    await acceptTask(w.a2a, { id: "t1", text: TEXT });
    w.open[0] = { number: 7, title: "Add multiply", labels: [] };
    expect(await w.state()).toBe("canceled");
    w.open.length = 0;
    expect(await w.state()).toBe("canceled");
  });

  test("is not lost silently when GitHub fails", async () => {
    const down = async () => err({ kind: "failed" as const, message: "GitHub is down" });
    const w = world({ writer: { createPatrolIssue: down, closeIssue: down } });
    const answer = await acceptTask(w.a2a, { id: "t1", text: TEXT });
    expect(answer).toMatchObject({ error: { code: -32603, message: "GitHub is down" } });
    expect(await w.state()).toBe(-32001);
  });
});

test("a2a task prints the answer, and refuses a wrong call", async () => {
  const w = world();
  const out: string[] = [];
  const io = { out: (l: string) => void out.push(l), err: (l: string) => void out.push(l) };
  const run = (...args: string[]) => runA2ATask(args, () => w.a2a, io);
  expect(await run("accept", "--id=t1", "--text=-Add x", "--budget=20")).toBe(0);
  expect(JSON.parse(out.pop() ?? "")).toMatchObject({ result: { id: "t1", inputText: "-Add x" } });
  expect(await run("show", "--id", "t1")).toBe(0);
  expect(await run("cancel", "--id", "t1")).toBe(0);
  expect(JSON.parse(out.pop() ?? "").result.state).toBe("canceled");
  expect(await run("show", "--id", "t9")).toBe(0);
  expect(JSON.parse(out.pop() ?? "").error.code).toBe(-32001);
  expect(await run("accept")).toBe(1);
  expect(await run("accept", "--id=t2", "--text=x", "--budget=much")).toBe(1);
  expect(await run("paint", "--id=t2")).toBe(1);
});
