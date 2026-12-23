import { expect, test } from "bun:test";
import { commandFailures, sandboxFailures } from "./bake-watch";
import type { ModelCall } from "./model-server";

const call = (results: string[], errors: string[]) => ({
  at: 0,
  call: { model: "m", prompt: "", results, errors } satisfies ModelCall,
});

test("failed commands are counted once each, by what they printed", () => {
  const denied = (name: string) => `Permission denied for ${name}.ts`;
  const calls = [
    call([], []),
    call([denied("rule0001")], [denied("rule0001")]),
    call([denied("rule0001"), "fine"], [denied("rule0001")]),
    call([denied("rule0002")], [denied("rule0002")]),
    call(["no such file"], ["no such file"]),
  ];
  expect(commandFailures(calls)).toEqual(["2 x Permission denied for ….ts", "1 x no such file"]);
});

test("a command that the sandbox could not start breaks a rule, an ordinary failure does not", () => {
  const lost = "Exit code 1\nbwrap: Can't find source path /tmp/claude-1/claude-settings-1.json";
  expect(sandboxFailures([call(["1 fail"], ["1 fail"])])).toEqual([]);
  expect(sandboxFailures([call([lost], [lost])])).toHaveLength(1);
});
