import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runWebhook } from "./webhook";

const PATH = "/home/.shipwright/webhook-secret";
const OLD = "0123456789abcdef".repeat(4);

function world(files: Record<string, string> = {}) {
  const w = fakeWorkspace({ files });
  const run = (...args: string[]) => runWebhook(args, w.ws, async () => ok(true), w.io);
  return { ...w, run };
}

describe("webhook secret words", () => {
  test.each(["regenrate", "bogus", "SHOW", ""])("AC-1: refuses the word '%s'", async (word) => {
    const stored = world({ [PATH]: `${OLD}\n` });
    expect(await stored.run("secret", word)).not.toBe(0);
    const said = `${stored.output()}\n${stored.errors()}`;
    expect(said).toContain(word);
    expect(said).not.toContain(OLD);
    expect(stored.files.get(PATH)).toBe(`${OLD}\n`);

    const empty = world();
    expect(await empty.run("secret", word)).not.toBe(0);
    expect(`${empty.output()}\n${empty.errors()}`).not.toMatch(/[0-9a-f]{64}/);
    expect(empty.files.has(PATH)).toBe(false);
  });

  test("AC-2: show and regenerate still work after a mistyped word", async () => {
    const w = world({ [PATH]: `${OLD}\n` });
    expect(await w.run("secret", "regenrate")).not.toBe(0);
    w.output();
    expect(await w.run("secret", "show")).toBe(0);
    expect(w.output()).toBe(OLD);
    expect(await w.run("secret", "regenerate")).toBe(0);
    const fresh = w.files.get(PATH)?.trim() ?? "";
    expect(fresh).toMatch(/^[0-9a-f]{64}$/);
    expect(fresh).not.toBe(OLD);
    expect(w.output()).toContain(fresh);
    expect(await w.run("secret", "show")).toBe(0);
    expect(w.output()).toBe(fresh);
  });
});
