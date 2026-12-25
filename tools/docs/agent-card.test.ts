import { expect, test } from "bun:test";
import { buildDashboardAgentCard } from "../../dashboard/services/frontier";
import { buildAgentCard } from "../../src/contexts/platform";

test("the command and the dashboard show the same agent card", () => {
  const { cardIntegrity: _, ...served } = buildDashboardAgentCard("http://127.0.0.1:8767", "1.2.3");
  const printed = buildAgentCard({ version: "1.2.3", url: "http://127.0.0.1:8767" });
  const skills = printed.skills.map(({ id, name, tags }) => ({ id, name, tags }));
  const expected: unknown = { ...printed, skills };
  expect<unknown>(served).toEqual(expected);
});
