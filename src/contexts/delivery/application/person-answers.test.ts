import { describe, expect, test } from "bun:test";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { answerRun, type PersonAnswer } from "./person-answers";
import { sendPersonNote } from "./person-notes";
import { runPipelineCommand } from "./pipeline";

const AT = "2026-12-25T10:00:00Z";
const event = (type: string, more: Partial<RunEvent> = {}): RunEvent => ({
  ...{ type, ts: AT, ts_epoch: 1, run_id: "r1", issue: 7 },
  ...more,
});
const WORKS = [event("pipeline.started")];
const WAITS = [...WORKS, event("stage.gate_waiting", { stage: "merge" })];

async function answered(history: readonly RunEvent[], answer: PersonAnswer) {
  const { signals } = createInMemoryDurability(() => 0);
  const sent = await answerRun(signals, history, answer, AT);
  const took = async (runId: string, name: string) => {
    const signal = await signals.take(runId, name);
    return signal.ok ? (signal.value?.payload ?? null) : null;
  };
  return { said: sent.ok ? sent.value.stage : sent.error.message, took };
}

describe("a person answers the waiting run of an issue", () => {
  test("an approval names the stage where it waits, and the daemon goes on", async () => {
    const { said, took } = await answered(WAITS, { kind: "approve", issue: "#7" });
    expect(said).toBe("merge");
    expect(await took("r1", "approve:merge")).toMatchObject({ stage: "merge" });
    expect(await took("r1", "go-on:merge")).not.toBeNull();
  });

  test("an approval of another stage than the person saw is refused", async () => {
    const { said, took } = await answered(WAITS, { kind: "approve", issue: "7", stage: "plan" });
    expect(said).toBe("The run of issue #7 waits at merge, not at plan.");
    expect(await took("r1", "go-on:merge")).toBeNull();
    expect((await answered(WORKS, { kind: "approve", issue: "7" })).said).toContain("is working");
    expect((await answered(WAITS, { kind: "approve", issue: "8" })).said).toContain("No run");
  });

  test("a rejection ends a run that waits, and orders the daemon to stop one that works", async () => {
    const no = { kind: "reject", issue: "7", text: "too big" } as const;
    const waits = await answered(WAITS, no);
    expect(await waits.took("r1", "cancel")).toMatchObject({ reason: "too big" });
    expect(await waits.took("r1", "go-on:merge")).not.toBeNull();
    expect(await waits.took("issue-7", "cancel")).toBeNull();
    const works = await answered(WORKS, no);
    expect(await works.took("issue-7", "cancel")).toMatchObject({ reason: "too big" });
  });

  test("of issue #7 in two repositories, the one that the person means is answered", async () => {
    const spawned = { run_id: undefined, repo: "acme/web" };
    const history = [
      event("pipeline.started", { repo: "acme/calc" }),
      event("daemon.spawn", spawned),
      event("pipeline.started", { repo: "acme/web", run_id: "r2" }),
    ];
    const no = { kind: "reject", text: "too big" } as const;
    const unclear = await answered(history, { ...no, issue: "7" });
    expect(unclear.said).toContain("name one of acme/calc#7, acme/web#7");
    const here = await answered(history, { ...no, issue: "7", here: "acme/calc" });
    expect(await here.took("r1", "cancel")).not.toBeNull();
    const named = await answered(history, { ...no, issue: "Acme/web#7", here: "acme/calc" });
    expect(await named.took("r2", "cancel")).not.toBeNull();
    expect(await named.took("issue-7#acme/web", "cancel")).not.toBeNull();
    expect((await answered(history, { ...no, issue: "acme/api#7" })).said).toContain("No run");
  });

  test("the command line reads the issue, the stage and the reason", () => {
    const parse = (...args: string[]) => {
      const parsed = parsePipelineArgs(args);
      return parsed.ok ? parsed.value : parsed.error;
    };
    const answer = { kind: "answer", issue: "7" };
    expect(parse("approve", "--issue", "7")).toEqual({ ...answer, answer: "approve" } as never);
    expect(parse("approve", "merge", "--issue", "7")).toMatchObject({ ...answer, stage: "merge" });
    expect(parse("approve", "merge")).toEqual({ kind: "approve", stage: "merge" });
    expect(parse("approve", "nonsense", "--issue", "7")).toContain("Unknown stage");
    expect(parse("reject", "--issue", "7", "too big")).toMatchObject({
      ...answer,
      text: "too big",
    });
    expect(parse("reject", "too big")).toContain("Usage");
  });
});

/** A pipeline whose review needs a person, stopped there. */
async function waitingRun() {
  const stages = TEMPLATE.stages.map((s) => ({
    ...s,
    gate: s.id === "review" ? ("approve" as const) : ("auto" as const),
  }));
  const env = makePipelinePorts({ template: { ...TEMPLATE, stages } });
  const out: string[] = [];
  const goals: string[] = [];
  const { runBuildLoop } = env.ports.loopRunner;
  env.ports.loopRunner.runBuildLoop = (req) => {
    goals.push(req.goal);
    return runBuildLoop.call(env.ports.loopRunner, req);
  };
  const run = async (...args: string[]) => {
    const parsed = parsePipelineArgs(args);
    if (!parsed.ok) throw new Error(parsed.error);
    const res = await runPipelineCommand(parsed.value, env.ports, (line) => out.push(line));
    if (!res.ok) throw new Error(res.error.message);
    return res.value;
  };
  const { runId = "", status } = await run("start", "--goal", "Add dates");
  expect(status).toBe("waiting_approval");
  const history = [
    event("pipeline.started", { run_id: runId }),
    event("stage.gate_waiting", { run_id: runId, stage: "review" }),
  ];
  return { env, history, resume: () => run("resume"), goals, out };
}

describe("the run acts on the answer when it goes on", () => {
  test("a rejected run ends, and says that a person stopped it", async () => {
    const { env, history, resume, out } = await waitingRun();
    const { signals } = env.durability;
    await answerRun(signals, history, { kind: "reject", issue: "7", text: "too big" }, AT);
    expect(await resume()).toMatchObject({ exitCode: 1, status: "aborted" });
    expect(out.join("\n")).toContain("⏹ Stopped by a person: too big");
  });

  test("a change request builds again and asks again: an older approval was for the older change", async () => {
    const { env, history, resume, goals } = await waitingRun();
    const { signals } = env.durability;
    await answerRun(signals, history, { kind: "approve", issue: "7" }, AT);
    await sendPersonNote(signals, history, { issue: "7", text: "Use UTC" }, AT);
    expect((await resume()).status).toBe("waiting_approval");
    expect(goals).toHaveLength(2);
    expect(goals[1]).toContain("- Use UTC");
    await answerRun(signals, history, { kind: "approve", issue: "7" }, AT);
    expect((await resume()).status).toBe("complete");
  });
});
