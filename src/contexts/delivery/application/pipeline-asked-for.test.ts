import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import type { PipelineState } from "../domain/pipeline-types";
import { runPipelineCommand } from "./pipeline";
import { askedForNote, refuseUnaskedOnce } from "./pipeline-asked-for";
import type { StageContext } from "./pipeline-stage-intake";
import { judgeMerge } from "./pipeline-stage-merge";

const ASKED = 'CHANGE: src/a.ts | checks tokens | ASKED: "Add JWT"';
const EXTRA = "CHANGE: src/a.ts | renames the cookie | UNASKED: everybody is signed out";
const PART = "src/a.ts: renames the cookie (everybody is signed out)";

/** Runs a pipeline whose reviewer gives these reports in turn; the last one repeats. */
async function runWith(reports: readonly string[]) {
  const env = makePipelinePorts();
  const ask = env.ports.agent.runTask.bind(env.ports.agent);
  const prompts: string[] = [];
  env.ports.agent.runTask = async (spec) => {
    const answer = await ask(spec);
    if (!spec.prompt.includes("VERDICT: APPROVE") || !answer.ok) return answer;
    const report = reports[Math.min(prompts.length, reports.length - 1)];
    prompts.push(spec.prompt);
    return ok({ ...answer.value, summary: `${report}\nVERDICT: APPROVE` });
  };
  const args = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates"]);
  if (!args.ok) throw new Error(args.error);
  const out: string[] = [];
  const res = await runPipelineCommand(args.value, env.ports, (line) => out.push(line));
  if (!res.ok) throw new Error(res.error.message);
  return { state: res.value, out: out.join("\n"), prompts };
}

describe("a change that does something nobody asked for (ADR-0105)", () => {
  test("goes back to the engineer, and is approved without the extra part", async () => {
    const { state, out, prompts } = await runWith([`${ASKED}\n${EXTRA}`, ASKED]);
    expect(out).toContain("nobody asked for");
    expect(out).toContain("Self-healing cycle");
    expect(prompts).toHaveLength(2);
    expect(state.status).toBe("complete");
    expect(out).not.toContain("a person decides");
  });

  test("is sent back only once: a working fix is not lost, and a person decides", async () => {
    const { state, out, prompts } = await runWith([`${ASKED}\n${EXTRA}`]);
    expect(prompts).toHaveLength(2);
    expect(state.status).toBe("complete");
    expect(out).toContain(`so a person decides: ${PART}`);
  });

  test("waits at the merge stage", async () => {
    const git = { headSha: async () => ({ ok: false }) };
    const ctx = { ports: { git } } as unknown as StageContext;
    const state = { stages: [], unaskedChange: PART } as unknown as PipelineState;
    const verdict = await judgeMerge(state, "a".repeat(40), ctx);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons).toEqual([`the change does something that nobody asked for: ${PART}`]);
  });

  test("a review that says nothing about it costs no new build", async () => {
    const { state, prompts, out } = await runWith(["Looks good."]);
    expect([state.status, prompts.length]).toEqual(["complete", 1]);
    expect(out).not.toContain("Self-healing cycle");
  });
});

describe("who can ask for something", () => {
  const ctxWith = (report: string) => {
    const read = async (path: string) => ok(path.endsWith("review.md") ? report : "{}");
    const ports = { artifacts: { read }, git: { diffText: async () => "" } };
    return { repoRoot: "/repo", ports } as unknown as StageContext;
  };
  const state = { goal: "Add JWT", runId: "r", baseBranch: "main" };

  test("a person who writes to the run counts, and a plan does not", async () => {
    const ctx = ctxWith('CHANGE: a.ts | logs out | ASKED: "log people out"');
    const told = { ...state, personNotes: ["Also log people out."] } as unknown as PipelineState;
    expect(await askedForNote(told, ctx)).toBe("");
    const untold = state as unknown as PipelineState;
    expect(await askedForNote(untold, ctx)).toContain("the request does not hold the quoted words");
  });

  test("an unproved quote does not stop the change", async () => {
    const ctx = ctxWith('CHANGE: a.ts | logs out | ASKED: "log people out"');
    expect(await refuseUnaskedOnce(state as unknown as PipelineState, ctx)).toEqual(ok(""));
  });
});
