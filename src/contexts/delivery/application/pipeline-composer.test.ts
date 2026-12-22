import { describe, expect, test } from "bun:test";
import { runPipelineComposer } from "./pipeline-composer";

function ask(...args: string[]) {
  const said: string[] = [];
  const line = (text: string) => void said.push(text);
  const code = runPipelineComposer(args, { out: line, err: line });
  return Promise.resolve(code).then((c) => ({ code: c, text: said.join("\n") }));
}

describe("pipeline composer", () => {
  test("a composed pipeline can be changed and stays valid", async () => {
    const made = await ask("create", '{"complexity":5}');
    expect(made.code).toBe(0);
    const longer = await ask("insert", made.text, "build", "lint");
    expect(JSON.parse(longer.text).stages.map((s: { id: string }) => s.id)).toContain("lint");
    expect((await ask("validate", longer.text)).code).toBe(0);
    expect((await ask("downgrade", made.text, "build")).code).toBe(0);
    expect((await ask("insert", made.text, "nowhere", "lint")).code).toBe(1);
  });

  test("refuses what is no pipeline or no analysis", async () => {
    for (const bad of ["{}", "null", "[]", "not json", '{"stages":7}']) {
      for (const sub of ["insert", "downgrade", "validate"]) {
        const answer = await ask(sub, bad, "build", "lint");
        expect(answer.code).toBe(1);
        expect(answer.text).not.toContain("undefined");
      }
    }
    for (const sub of ["create", "estimate"]) {
      expect(await ask(sub, "{oops")).toEqual({ code: 1, text: "Not a JSON analysis: {oops" });
    }
  });
});
