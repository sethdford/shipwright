import { describe, expect, it } from "vitest";
import type { DaemonEvent } from "../types/index.js";
import { handleLogsAndInspectRoute, type LogsAndInspectRouteDeps } from "./logs.js";
import { handleMemoryAndPatrolRoute } from "./memory.js";

const at = { ts: "2026-12-25T10:00:00Z" };
const lesson = { ...at, type: "learning.run-lesson" };
const EVENTS = [
  { ...at, type: "pipeline.started", issue: "acme/web#7", run_id: "r1" },
  { ...at, type: "pipeline.started", issue: 8, run_id: "r2" },
  { ...lesson, kind: "failure", runId: "r1", signature: "s", stage: "test", symptom: "adds > two numbers" },
  { ...lesson, kind: "failure", runId: "r2", signature: "s", stage: "test", symptom: "of another issue" },
  { ...lesson, kind: "repair", runId: "r1", signature: "s", fix: "Added instead of multiplied" },
  { ...at, type: "stage.skipped", issue: "acme/web#7", stage: "design", reason: "label:hotfix" },
  { ...at, type: "stage.skipped", issue: 8, stage: "plan", reason: "of another issue" },
  { ...at, type: "stage.failed", issue: "acme/web#7", stage: "build", error: "no test movement" },
];

const decision = { kind: "decision", repo: "Acme/Web", at: "2026-12-25T09:00:00Z" };
const ROUTING = [
  { ...decision, issue: 7, difficulty: { tier: "small", reasons: ["2 files named"] }, adjustments: ["budget cut"] },
  { ...decision, issue: 8, difficulty: { tier: "large", reasons: ["of another issue"] } },
];

async function ask(what: string) {
  const path = `/api/pipeline/${encodeURIComponent("acme/web#7")}/${what}`;
  const deps = { readEvents: () => EVENTS, routing: () => ROUTING } as unknown as LogsAndInspectRouteDeps;
  return handleLogsAndInspectRoute(new Request(`http://localhost${path}`), path, deps)?.json();
}

describe("what the runs of an issue wrote down", () => {
  it("names each failure with what repaired it, and what stopped a run", async () => {
    const { failures } = (await ask("failures")) as { failures: object[] };
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatchObject({ type: "test", description: "adds > two numbers", fix: "Added instead of multiplied" });
    expect(failures[1]).toMatchObject({ type: "build", error: "no test movement" });
  });

  it("gives the reasons of this issue only", async () => {
    expect(await ask("reasoning")).toEqual({
      reasoning: [
        { stage: "routing", content: "small work: 2 files named; budget cut", at: decision.at },
        { stage: "design", content: "label:hotfix", at: at.ts },
      ],
    });
  });
});

describe("the memory on the Insights page", () => {
  const memory = { patterns: [{ pattern: "p" }], decisions: [{ action: "auth" }], learnings: [{ content: "l" }] };
  const reaped = { ...at, type: "daemon.reap", issue: 8, decision: "retry" } as DaemonEvent;
  const show = async (what: string) =>
    handleMemoryAndPatrolRoute(`/api/memory/${what}`, {
      ...{ memoryDir: "/none", readMemoryFiles: () => [{ pattern: "of an older version" }] },
      ...{ readEvents: () => [reaped], memory: () => memory },
    })?.json();

  it("is what shipwright remembers, and not the files of an older version", async () => {
    expect(await show("patterns")).toEqual({ patterns: memory.patterns });
    expect(await show("global")).toEqual({ learnings: memory.learnings });
  });

  it("lists what the daemon decided about failed runs", async () => {
    const decided = { ts: at.ts, action: "After a failed run", outcome: "retry", issue: 8 };
    expect(await show("decisions")).toEqual({ decisions: [...memory.decisions, decided] });
  });
});
