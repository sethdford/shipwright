import { expect, test } from "bun:test";
import { type MutationPort, runMutate } from "../index";

const SOURCE = [
  "export const a = (x: number) => x === 1;",
  "export const b = (x: number) => x === 2;",
  "export const c = (x: number) => x === 3;",
  "",
].join("\n");

/** Three mutants. The tests pass on the original file and catch only the first mutant. */
function portThatKillsOne(): MutationPort {
  let content = SOURCE;
  let tried = 0;
  return {
    nowIso: () => "2027-01-02T00:00:00Z",
    gitDiff: async () => null,
    readTextFile: () => content,
    writeTextFile: (_path, next) => {
      content = next;
    },
    runTest: async () => {
      const mutated = content !== SOURCE;
      if (mutated) tried++;
      return { passed: !mutated || tried > 1, timedOut: false, durationMs: 1, stderr: "" };
    },
    recordReport: async () => {},
  };
}

test("1 of 3 mutants killed (33.333...%) meets a --min-score of 33.33", async () => {
  const out: string[] = [];
  const code = await runMutate(
    ["--file", "src/sample.ts", "--min-score", "33.33", "--json"],
    portThatKillsOne(),
    { out: (line) => out.push(line), err: () => {} },
  );
  const { total, killed, verdict } = JSON.parse(out.join("\n"));
  expect({ code, total, killed, verdict }).toEqual({
    code: 0,
    total: 3,
    killed: 1,
    verdict: "pass",
  });
});
