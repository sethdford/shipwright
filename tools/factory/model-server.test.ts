import { expect, test } from "bun:test";
import { callOf, startModel } from "./model-server";

const user = (content: string | { type: string; [key: string]: unknown }[]) => ({
  role: "user",
  content,
});
const result = (content: string, is_error = false) => ({ type: "tool_result", content, is_error });

test("a call holds the results since the last question, and names the failed ones", () => {
  const first = [user("Iteration 1"), user([result("made")]), user([result("tested")])];
  expect(callOf({ messages: first }).results).toEqual(["made", "tested"]);

  const second = [...first, user([{ type: "text", text: "Iteration 2" }])];
  expect(callOf({ messages: second })).toMatchObject({ results: [], errors: [] });
  const refused = callOf({ messages: [...second, user([result("denied", true)])] });
  expect(refused).toMatchObject({ results: ["denied"], errors: ["denied"] });
  expect(refused.prompt).toContain("Iteration 1");
  expect(refused.sent).toBeGreaterThan(callOf({ messages: first }).sent);
});

test("a step runs in the shell that the agent has: Bash in Claude Code, bash in Pi", async () => {
  const model = startModel(() => ({ bash: "true" }));
  const shell = async (name: string) => {
    const body = JSON.stringify({ tools: [{ name: "read" }, { name }], messages: [user("go")] });
    const said = await fetch(`${model.url}/v1/messages`, { method: "POST", body });
    return ((await said.json()) as { content: { name: string }[] }).content[0]?.name;
  };
  expect([await shell("Bash"), await shell("bash")]).toEqual(["Bash", "bash"]);
  model.stop();
});
