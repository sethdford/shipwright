import { expect, test } from "bun:test";
import type { DecomposePort } from "../../contexts/planning";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { fakeLoopPorts } from "../../testing/fake-loop-ports";
import { makePipelinePorts } from "../../testing/fake-pipeline-ports";
import { loopCommand } from "./loop";

/** Runs `loop` with only the given files on disk, and records every agent that was asked. */
async function run(files: Record<string, string>, ...args: string[]) {
  const prompts: string[] = [];
  const { ports } = fakeLoopPorts({
    responses: ["LOOP_COMPLETE"],
    fileContents: files,
    git: { statusShort: async () => "?? new.txt" },
  });
  const real = ports.agent;
  const loop = {
    ...ports,
    agent: {
      ...real,
      runTask: async (spec: Parameters<typeof real.runTask>[0]) => {
        prompts.push(spec.prompt);
        return real.runTask(spec);
      },
    },
  };
  const base = makePipelinePorts({}).ports;
  const handoff = {
    prepare: async () => ok("/copy"),
    carryOver: async () => ok("/moved"),
    exportAndApply: async (_to: string, sha: string) => ok({ applied: true, sha }),
    cleanup: async () => {},
  };
  const decompose = {
    repoFiles: async () => [],
    agent: {
      decide: async () => {
        prompts.push("cut the goal");
        const usage = { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 };
        return err({ kind: "auth" as const, message: "not logged in", usage });
      },
    },
  } as unknown as DecomposePort;
  const io = captureIO();
  const pipeline = { ...base, handoff };
  const ctx = commandContext(io, undefined, {}, undefined, { loop, pipeline, decompose });
  const code = await loopCommand.run(["x", ...args], ctx);
  return { code, prompts, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}

for (const [path, flags] of [
  ["/nofile", []],
  ["/gone/checklist.md", []],
  ["/nofile", ["--worktree"]],
  ["/gone/checklist.md", ["--agents", "2"]],
] as const) {
  test(`AC-1: a missing ${path} stops the loop ${flags.join(" ")} before any agent`, async () => {
    const r = await run({ "/other.md": "- ok" }, "--definition-of-done", path, ...flags);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(path);
    expect(r.prompts).toEqual([]);
    expect(r.out).not.toContain("▸ Iteration");
  });
}

for (const [name, text, flags] of [
  ["a checklist", "- the sum of a and b is tested", []],
  ["a checklist in a copy", "- the docs name the flag", ["--worktree"]],
  ["an empty file", "", []],
] as const) {
  test(`AC-2: ${name} is read and the loop runs, while a missing file is refused`, async () => {
    const files = { "/dod.md": text };
    const r = await run(files, "--definition-of-done", "/dod.md", ...flags);
    expect(r.code).toBe(0);
    expect(r.prompts[0]).toContain(text);
    const missing = await run(files, "--definition-of-done", "/absent.md", ...flags);
    expect(missing.code).not.toBe(0);
    expect(missing.prompts).toEqual([]);
  });
}
