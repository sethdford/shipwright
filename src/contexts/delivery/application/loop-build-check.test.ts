import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { fakeLoopPorts } from "../../../testing/fake-loop-ports";
import { parseLoopArgs } from "../domain/loop-args";
import { runLoop } from "./loop";

const CHECK = "bun run check:build";

/** Runs a loop whose engineer always says it is done, and whose check fails the first `failures` times. */
async function loop(failures: number, maxIterations = 9) {
  const fake = fakeLoopPorts({ responses: Array(6).fill("Done.\nLOOP_COMPLETE") });
  const prompts: string[] = [];
  let checks = 0;
  const ports = {
    ...fake.ports,
    agent: {
      ...fake.ports.agent,
      runTask: async (spec: Parameters<typeof fake.ports.agent.runTask>[0]) => {
        prompts.push(`${spec.prompt}\n${spec.data ?? ""}`);
        return fake.ports.agent.runTask(spec);
      },
    },
    commands: {
      run: async (cmd: string) => {
        const passed = cmd !== CHECK || ++checks > failures;
        const output = `ledger.ts: regex too complex${"\nPASS".repeat(60)}`;
        return ok({ passed, timedOut: false, tail: "PASS", output });
      },
    },
  };
  const args = parseLoopArgs(["Add a widget", "--test-cmd", "bun test"]);
  if (!args.ok || args.value.kind !== "run") throw new Error("expected run args");
  const out: string[] = [];
  const opts = { ...args.value.options, checkCmd: CHECK, maxIterations, autoExtend: false };
  const res = await runLoop(opts, ports, (l) => out.push(l));
  return { status: res.ok ? res.value.status : res.error.message, prompts, checks, out };
}

describe("the repository's quick checks before a build is accepted", () => {
  test("a build that passes them is accepted at once", async () => {
    const r = await loop(0);
    expect([r.status, r.prompts.length, r.checks]).toEqual(["complete", 1, 1]);
  });

  test("a failing check goes back to the engineer with what it said", async () => {
    const r = await loop(1);
    expect([r.status, r.prompts.length]).toEqual(["complete", 2]);
    expect(r.out).toContain(`  ✗ LOOP_COMPLETE refused: \`${CHECK}\` fails (1/2)`);
    expect(r.prompts[1]).toContain("ledger.ts: regex too complex");
  });

  test.each([
    ["after two rounds", 9, 3],
    ["on the last iteration", 1, 1],
  ])("a check that keeps failing stops holding the build %s", async (_when, max, rounds) => {
    const r = await loop(99, max);
    expect([r.status, r.prompts.length]).toEqual(["complete", rounds]);
    expect(r.out.join("\n")).toContain("still fails; the checks of the pull request decide");
  });
});
