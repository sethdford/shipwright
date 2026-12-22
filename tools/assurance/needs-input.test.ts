import { describe, expect, test } from "bun:test";
import { commands } from "../../src/cli/commands";
import { runCli } from "./run-cli";

const needs = commands.flatMap((c) =>
  Object.entries(c.needs ?? {}).map(([sub, inputs]) => [c.name, sub, inputs] as const),
);
const notBuilt = commands.flatMap((c) =>
  Object.keys(c.notBuilt ?? {}).map((sub) => [c.name, sub] as const),
);

describe("no command answers from numbers that nobody gave it", () => {
  test.each(needs)("%s %s refuses to run without its input", async (name, sub) => {
    const { code, text } = await runCli([name, sub]);
    expect(code).toBe(2);
    expect(text).toContain("nothing was checked or changed");
  });

  test.each(needs)("%s %s documents the input it needs", async (name, _sub, inputs) => {
    const { text } = await runCli([name, "--help"]);
    const command = commands.find((c) => c.name === name);
    const shown = `${command?.usage} ${command?.moreFlags?.join(" ") ?? ""} ${text}`;
    const flags = inputs.filter((i) => i.startsWith("--")).flatMap((i) => i.split("|"));
    expect(flags.filter((flag) => !shown.includes(flag))).toEqual([]);
  });

  test.each(notBuilt)(
    "%s %s says it is not built, and help does not offer it",
    async (name, sub) => {
      const ran = await runCli([name, sub]);
      expect(ran.code).toBe(2);
      expect(ran.text).toContain(`${sub} is not built yet, so nothing was done.`);
      const { text } = await runCli([name, "--help"]);
      const offered = `${commands.find((c) => c.name === name)?.usage}\n${text}`;
      expect(offered).not.toMatch(new RegExp(`(?:[<|]${sub}[|>]|^\\s+${sub}\\s)`, "m"));
    },
  );
});
