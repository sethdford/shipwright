import { describe, expect, test } from "bun:test";
import type { TaskSpec } from "../../../shared/kernel/ports";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { hearDuringBuild, sendPersonNote } from "./person-notes";
import { runPipelineCommand } from "./pipeline";

const AT = "2026-12-24T20:00:00Z";
const event = (type: string, more: Partial<RunEvent> = {}): RunEvent => ({
  ...{ type, ts: AT, ts_epoch: 1, run_id: "r1", issue: 7 },
  ...more,
});
const STARTED = event("pipeline.started");

describe("a message goes to the open run of its issue", () => {
  const send = async (history: readonly RunEvent[], text = "Use UTC", issue = "7") => {
    const { signals } = createInMemoryDurability(() => 0);
    const sent = await sendPersonNote(signals, history, { issue, text }, AT);
    return { sent, heard: await hearDuringBuild(signals, "r1") };
  };

  test("a run that works or waits gets it", async () => {
    const waiting = event("stage.gate_waiting", { stage: "plan" });
    for (const history of [[STARTED], [STARTED, waiting]]) {
      const { sent, heard } = await send(history, " Use UTC ", "#7");
      expect(sent).toEqual({ ok: true, value: "r1" });
      expect(heard).toContain("- Use UTC");
    }
  });

  test("without an open run, or without a text, nothing is sent and the answer says why", async () => {
    const refused = async (...args: Parameters<typeof send>) => {
      const { sent, heard } = await send(...args);
      expect(heard).toBe("");
      return sent.ok ? "sent" : sent.error.message;
    };
    const ended = event("pipeline.completed", { result: "success" });
    expect(await refused([STARTED, ended])).toContain("No run of issue #7 is open");
    expect(await refused([STARTED], "x", "8")).toContain("No run of issue #8 is open");
    expect(await refused([STARTED], "  ")).toContain("empty");
    expect(await refused([STARTED], "x".repeat(4001))).toContain("the limit is 4000");
  });

  test("the command line reads the issue and the text, also one that starts with a dash", () => {
    const parse = (...args: string[]) => parsePipelineArgs(["message", ...args]);
    const expected = { ok: true as const, value: { kind: "message" as const, issue: "7" } };
    expect(parse("--issue", "7", "Use UTC")).toMatchObject({
      value: { ...expected.value, text: "Use UTC" },
    });
    expect(parse("--issue", "7", "--text=--resume")).toMatchObject({ value: { text: "--resume" } });
    expect(parse("--issue", "7").ok).toBe(false);
    expect(parse("Use UTC").ok).toBe(false);
  });
});

/** Runs a pipeline and sends `Use UTC` when the given stage starts. */
async function runWithNoteAt(stage: string, extraStages: typeof TEMPLATE.stages = []) {
  const template = { ...TEMPLATE, stages: [...TEMPLATE.stages, ...extraStages] };
  const env = makePipelinePorts({ template });
  const now = Date.parse(AT);
  const ports = { ...env.ports, now: () => now };
  const goals: string[] = [];
  const reviews: TaskSpec[] = [];
  ports.handoff.protectedPaths = async () => ["docs/adr/*"];
  const { runBuildLoop } = env.ports.loopRunner;
  ports.loopRunner.runBuildLoop = (req) => {
    goals.push(req.goal);
    return runBuildLoop.call(env.ports.loopRunner, req);
  };
  const runTask = env.ports.agent.runTask.bind(env.ports.agent);
  ports.agent.runTask = (spec) => {
    if (spec.prompt.includes("VERDICT")) reviews.push(spec);
    return runTask(spec);
  };
  let runId = "";
  const enqueue = env.durability.queue.enqueue.bind(env.durability.queue);
  env.durability.queue.enqueue = (item) => {
    runId = item.runId;
    return enqueue(item);
  };
  const args = parsePipelineArgs(["start", "--goal", "Add dates", "--skip-gates"]);
  if (!args.ok) throw new Error(args.error);
  const out: string[] = [];
  let sent: Promise<unknown> | undefined;
  const res = await runPipelineCommand(args.value, ports, (line) => {
    out.push(line);
    if (line !== `▸ Stage: ${stage}` || sent) return;
    const payload = { text: "Use UTC" };
    sent = env.durability.signals.send({ runId, name: "person-note", payload });
  });
  if (!res.ok) throw new Error(res.error.message);
  return { status: res.value.status, goals, reviews, out: out.join("\n"), env };
}

describe("a run acts on what a person writes", () => {
  test("before the build, the build reads it, and the reviewer knows it", async () => {
    const { status, goals, reviews } = await runWithNoteAt("plan");
    expect(status).toBe("complete");
    expect(goals).toHaveLength(1);
    expect(goals[0]).toContain("Files that only a person changes"); // ADR-0094
    expect(goals[0]).toContain("- docs/adr/*");
    expect(goals[0]).toContain("- Use UTC");
    expect(reviews[0]?.data).toContain("- Use UTC");
  });

  test("after the build, the run builds, tests and reviews again before the pull request", async () => {
    const { status, goals, reviews, out, env } = await runWithNoteAt("review");
    expect(status).toBe("complete");
    expect(goals).toHaveLength(2);
    expect(goals[0]).not.toContain("Use UTC");
    expect(goals[1]).toContain("- Use UTC");
    expect(reviews).toHaveLength(2);
    expect(out).toContain("back to the build with it: Use UTC");
    expect(out).not.toContain("Self-healing");
    expect(env.prCreated).toHaveLength(1);
  });

  test("once the pull request is open, the run waits for the person", async () => {
    const later = [
      { id: "steward" as const, enabled: false, gate: "auto" as const, config: {} },
      { id: "merge" as const, enabled: true, gate: "auto" as const, config: {} },
    ];
    const { status, goals, out } = await runWithNoteAt("pr", later);
    expect(status).toBe("waiting_approval");
    expect(goals).toHaveLength(1);
    expect(out).toContain("the run waits for you: Use UTC");
    expect(out).not.toContain("▸ Stage: merge");
  });
});
