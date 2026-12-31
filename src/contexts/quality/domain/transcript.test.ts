import { describe, expect, test } from "bun:test";
import { redactTranscript, trajectoryOf } from "./transcript";

let id = 0;
const call = (name: string, input: Record<string, unknown> = {}, failed = false) => {
  const use = `t${++id}`;
  const lines = [
    {
      type: "assistant",
      message: { id: `m${id}`, content: [{ type: "tool_use", id: use, name, input }] },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: use, is_error: failed }] },
    },
  ];
  return lines.map((l) => JSON.stringify(l)).join("\n");
};
const bash = (command: string, failed = false) => call("Bash", { command }, failed);

describe("trajectoryOf", () => {
  test("counts what the agent did, and how its last tests ended", () => {
    const stream = [
      call("Read"),
      call("Edit"),
      bash("cd a && bun test x.test.ts", true),
      call("Edit"),
      bash("bun test"),
      call("Write"),
    ].join("\n");
    expect(trajectoryOf(stream)).toEqual({
      ...{ turns: 6, toolCalls: 6, failedCalls: 1, edits: 3, testRuns: 2 },
      ...{ lastTestsPassed: true, editsAfterTests: 1 },
    });
  });

  test("knows the test commands of the usual languages, and nothing that only looks like one", () => {
    const runs = (command: string) => trajectoryOf(bash(command))?.testRuns;
    for (const c of [
      ...["python -m pytest -q", "go test ./...", "cargo test --lib", "pnpm run test:unit"],
      ...["./gradlew :core:test --tests X", "npx vitest run a.spec.ts", "mvn -q test"],
    ])
      expect([c, runs(c)]).toEqual([c, 1]);
    for (const c of ["ls tests", "cat go.mod", "git commit -m 'test'", "rg latest"])
      expect([c, runs(c)]).toEqual([c, 0]);
  });

  test("an agent that ran no tests is not one whose tests failed, and no messages is null", () => {
    expect(trajectoryOf(call("Edit"))).toMatchObject({ lastTestsPassed: null, editsAfterTests: 1 });
    expect(trajectoryOf(bash("bun test", true))?.lastTestsPassed).toBe(false);
    expect(trajectoryOf("not a stream\n{broken")).toBeNull();
  });
});

describe("redactTranscript", () => {
  const line = (text: string) => JSON.stringify({ type: "assistant", message: { content: text } });

  test("takes out exact secrets and what looks like one, also deep inside, and stays readable", () => {
    const key = `ghp_${"a1B2".repeat(9)}`;
    const kept = redactTranscript(
      `${line(`x hunter2hunter2 "y"`)}\n${call("Bash", { command: `curl -H ${key}`, env: ["API_KEY=abc def"] })}\n`,
      ["hunter2hunter2", "ab"],
    );
    for (const secret of ["hunter2", "ghp_", "=abc"]) expect(kept).not.toContain(secret);
    expect(
      kept
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).type),
    ).toEqual([...["assistant", "assistant", "user"]]);
    expect(trajectoryOf(kept)?.toolCalls).toBe(1);
  });

  test("a line that was cut off is left out, because it could hold half a secret", () => {
    expect(redactTranscript(`${line("a")}\n{"type":"assistant","message":"hun`, [])).toBe(
      `${line("a")}\n`,
    );
  });
});
