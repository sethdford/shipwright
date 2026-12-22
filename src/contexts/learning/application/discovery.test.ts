import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runDiscovery } from "./discovery";

async function shared() {
  const world = fakeWorkspace({ env: { PIPELINE_ID: "p-1" } });
  const say = (...args: string[]) => runDiscovery(args, world.ws, world.io);
  await say("broadcast", "security", "src/*.ts", "Tokens expire", "after an hour");
  const id = world.output().match(/id: (\S+)/)?.[1] ?? "";
  return { ...world, say, id };
}

describe("discovery", () => {
  test("two discoveries of one second have two ids", async () => {
    const { say, id, output } = await shared();
    await say("broadcast", "security", "src/*.ts", "Another");
    expect(output()).not.toContain(id);
  });

  test("counts who found it helpful and who did not", async () => {
    const { say, id, output } = await shared();
    expect(await say("acknowledge", id, "helpful")).toBe(0);
    expect(await say("acknowledge", id, "unhelpful")).toBe(0);
    expect(await say("acknowledge", id)).toBe(0);
    output();
    await say("stats", id);
    const stats = JSON.parse(output());
    expect(stats).toMatchObject({ consumption_count: 3, helpful_count: 2 });
    expect(stats.consumed_by[0]).toMatchObject({ pipeline_id: "p-1", helpful: true });
  });

  test("refuses an id or a verdict that it does not know", async () => {
    const { say, id, errors } = await shared();
    expect(await say("acknowledge", "nope")).toBe(1);
    expect(await say("stats", "nope")).toBe(1);
    expect(errors()).toContain("No discovery: nope");
    expect(await say("acknowledge", id, "toString")).toBe(1);
    expect(await say("acknowledge", id, "maybe")).toBe(1);
    expect(errors()).toContain("helpful, unhelpful");
    expect(await say("stats")).toBe(1);
  });

  test("a query shows the id, a prompt does not", async () => {
    const { say, id, output } = await shared();
    await say("query", "src/a.ts");
    expect(output()).toContain(id);
    await say("inject", "src/a.ts");
    const prompt = output();
    expect(prompt).toContain("Tokens expire");
    expect(prompt).not.toContain(id);
    await say("stats", id);
    expect(output()).toContain('"consumption_count":0');
  });
});
