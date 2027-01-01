import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

/** Any explicit next step for a person; "Fix the code, and add each test" alone is not one. */
const FOR_A_PERSON =
  /\bby hand\b|\b(a|the) (person|human)\b|\bmanual(ly)?\b|\byou (need|have|must|should|can)\b|\b(shipwright|sw) pipeline (resume|start|approve)\b|\bnext( step)?:|\bwhat to do\b|\bto (go on|continue)\b|\b(run|start) (it|the run|the pipeline) again\b|\bresume the run\b/i;

/** A whole run in which the adversarial round proves the bug `name` with a failing test. */
async function run(name: string, repairs: boolean, extra: readonly string[] = []) {
  const path = `tests/${name}.test.ts`;
  const found = { tests: [{ path, claim: `${name} is wrong`, content: `test("${name}")` }] };
  const config = { adversarial: true, max_cycles: 3 };
  const stages = [
    ...TEMPLATE.stages.slice(0, 4).filter((s) => s.id !== "plan"),
    { id: "compound_quality" as const, enabled: true, gate: "auto" as const, config },
  ];
  const { ports, artifacts } = makePipelinePorts({ template: { ...TEMPLATE, stages } });
  const args = ["start", "--goal", "Add JWT", "--test-cmd", "bun test", ...extra];
  const parsed = parsePipelineArgs(args);
  if (!parsed.ok) throw new Error(parsed.error);
  const goals: string[] = [];
  const lines: string[] = [];
  let open = true;
  const usage = { costUsd: 0.1, inputTokens: 500, outputTokens: 10, durationMs: 1 };
  const runTask: typeof ports.agent.runTask = async (req) => {
    const attacks = req.prompt.includes("adversarial tester");
    if (!attacks && !req.prompt.includes("TEST: VALID")) return ports.agent.runTask(req);
    const json = `\`\`\`json\n${JSON.stringify(open ? found : { tests: [] })}\n\`\`\``;
    const summary = attacks ? json : "It is fair.\nTEST: VALID";
    return ok({ summary, usage, turns: 1, sessionId: "a" });
  };
  const suite: typeof ports.commands.run = async (_cmd, cwd) => {
    const fails = cwd === "/tmp/scratch" && open && artifacts.has(`${cwd}/${path}`);
    const tail = fails ? `(fail) ${name} [1.00ms]\n 1 fail` : "ok";
    return ok({ passed: !fails, timedOut: false, tail });
  };
  const build: typeof ports.loopRunner.runBuildLoop = async (req) => {
    goals.push(req.goal);
    if (repairs && req.goal.includes(path)) open = false;
    return ok({ output: "LOOP_COMPLETE" });
  };
  const ended = await runPipelineCommand(
    parsed.value,
    {
      ...ports,
      git: { ...ports.git, diffText: async () => "diff --git a/a.ts b/a.ts\n+ok" },
      commands: { run: suite },
      agent: { ...ports.agent, runTask },
      loopRunner: { runBuildLoop: build },
    },
    (l) => {
      lines.push(l);
    },
  );
  const exitCode = ended.ok ? ended.value.exitCode : -1;
  return { exitCode, goals, path, log: lines.join("\n") };
}

test("AC-1: a bug that outlasts the repair builds stops the run with what a person must do", async () => {
  for (const name of ["limit", "empty"]) {
    const r = await run(name, false);
    expect(r.log).toMatch(FOR_A_PERSON);
  }
});

test("AC-2: a bug found with no repair build left is repaired, or a person is told what to do", async () => {
  for (const name of ["limit", "empty"]) {
    const r = await run(name, true, ["--self-heal", "0"]);
    if (r.goals.length > 1) {
      expect(r.goals.slice(1).join("\n")).toContain(r.path);
      expect(r.exitCode).toBe(0);
    } else {
      expect(r.log).toMatch(FOR_A_PERSON);
    }
  }
});
