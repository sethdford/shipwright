import { expect, test } from "bun:test";
import { callOf } from "./model-server";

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
});
