import { expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { fakeAcceptance } from "../../../testing/fake-acceptance";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

const HEAD = "1".repeat(40);
const LOCKED = { status: "locked" as const, brief: "LOCKED", tests: ["t.test.ts"], costUsd: 0.2 };

interface Given {
  readonly prepared?: Parameters<typeof fakeAcceptance>[0];
  readonly args?: readonly string[];
  /** Where the branch left its base; another commit than its head when it already holds work. */
  readonly fork?: string;
  readonly planGate?: "auto" | "approve";
  /** The branch gets another commit after the plan. */
  readonly moves?: boolean;
  readonly planFails?: boolean;
}

async function run(given: Given = {}) {
  const stages = TEMPLATE.stages
    .filter((s) => ["intake", "plan", "build"].includes(s.id))
    .map((s) => (s.id === "plan" ? { ...s, gate: given.planGate ?? ("auto" as const) } : s));
  const { ports } = makePipelinePorts({ template: { ...TEMPLATE, stages } });
  const acceptance = fakeAcceptance(given.prepared ?? { prepared: LOCKED });
  const order: string[] = [];
  const usage = { costUsd: 0.1, inputTokens: 1, outputTokens: 1, durationMs: 1 };
  const flags = given.args ?? ["--skip-gates"];
  const args = ["start", "--goal", "Add JWT", "--test-cmd", "bun test", "--self-heal", "0"];
  const parsed = parsePipelineArgs([...args, ...flags]);
  if (!parsed.ok) throw new Error(parsed.error);
  const lines: string[] = [];
  const ended = await runPipelineCommand(
    parsed.value,
    {
      ...ports,
      git: {
        ...ports.git,
        forkPoint: async () => given.fork ?? HEAD,
        headSha: async () =>
          ok(given.moves && lines.some((l) => l.includes("Stage: build")) ? "2".repeat(40) : HEAD),
      },
      acceptance: {
        ...acceptance,
        prepare: async (req) => {
          order.push("tests start");
          await Bun.sleep(5);
          order.push("tests end");
          return acceptance.prepare(req);
        },
      },
      agent: {
        ...ports.agent,
        runTask: async (req) => {
          if (!req.prompt.includes("implementation plan")) return ports.agent.runTask(req);
          order.push("plan starts");
          await Bun.sleep(1);
          order.push("plan ends");
          if (given.planFails) return err({ kind: "auth", message: "refused", usage });
          return ok({ summary: "# Plan", usage, turns: 1, sessionId: "p" });
        },
      },
    },
    (l) => {
      lines.push(l);
    },
  );
  const log = lines.join("\n");
  return { exitCode: ended.ok ? ended.value.exitCode : -1, order, log, asked: acceptance.prepares };
}

const count = (order: readonly string[]) => order.filter((o) => o === "tests start").length;

test("the tests are written while the plan is, and the build takes them", async () => {
  const r = await run();
  expect(r.exitCode).toBe(0);
  expect(r.order.toSorted((a, b) => a.localeCompare(b))).toEqual([
    "plan ends",
    "plan starts",
    "tests end",
    "tests start",
  ]);
  expect(r.order.indexOf("tests start")).toBeLessThan(r.order.indexOf("plan ends"));
  expect(r.log.indexOf("written beside the plan")).toBeLessThan(r.log.indexOf("Stage: build"));
});

test("tests that could not be locked stop the run at the build, and nobody asks twice", async () => {
  const r = await run({ prepared: { prepared: { status: "failed", detail: "never red" } } });
  expect(r.exitCode).toBe(1);
  expect(r.log).toMatch(/Stage build failed: .*never red/s);
  expect(count(r.order)).toBe(1);
});

test("a plan that fails ends the run as before", async () => {
  const r = await run({ planFails: true });
  expect(r.exitCode).toBe(1);
  expect(r.log).toContain("Stage plan failed");
});

test.each([
  ["the branch already holds work", { fork: "3".repeat(40) }],
  ["a person still approves the plan", { planGate: "approve" as const, args: [] }],
])("they wait for the build when %s", async (_why, given) => {
  const r = await run(given);
  expect(r.log).not.toContain("written beside the plan");
  expect(r.order.slice(0, 2)).not.toContain("tests start");
});

test("without acceptance tests nothing is asked early", async () => {
  const r = await run({ args: ["--skip-gates", "--acceptance", "off"] });
  expect(r.asked).toHaveLength(0);
});

test("a branch that moved after the plan asks again", async () => {
  expect(count((await run({ moves: true })).order)).toBe(2);
});
