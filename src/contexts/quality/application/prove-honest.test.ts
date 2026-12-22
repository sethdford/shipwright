import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runProve } from "./prove";

const FILES = {
  "plain.ts": "export const hello = (name: string) => name.trim();\n",
  "none.md": "No contract here.\n",
};

function prove(...args: string[]) {
  const world = fakeWorkspace({
    files: FILES,
    answer: () => ({ stdout: "unsat\n" }),
  });
  return runProve(args, world.ws, world.io).then((code) => ({
    code,
    text: world.output() + world.errors(),
  }));
}

describe("prove says when it proved nothing", () => {
  test("a file without anything to prove", async () => {
    const answer = await prove("--synthesize", "plain.ts");
    expect(answer.code).toBe(2);
    expect(answer.text).toContain("NOT CHECKED");
    expect(answer.text).not.toContain("PROVED");
  });

  test("a lock on a file that states no contract", async () => {
    const answer = await prove("--spec-lock", "none.md", "none.md");
    expect(answer.code).toBe(2);
    expect(answer.text).toContain("NOT CHECKED");
  });

  test("a word that is not a proof", async () => {
    const answer = await prove("evrything");
    expect(answer.code).toBe(1);
    expect(answer.text).toContain('"evrything" is not a proof');
  });
});
