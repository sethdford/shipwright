import { expect, test } from "bun:test";
import { lookUp, optionValue, readFlags } from "./flags";

test("tells switches from options with a value", () => {
  const flags = readFlags(
    ["--json", "--file", "a", "--file", "--json", "-h", "--id"],
    ["--file", "--id"],
  );
  expect(flags.has("--json")).toBe(true);
  expect(flags.has("--help", "-h")).toBe(true);
  expect(flags.has("--file", "a")).toBe(false);
  expect(flags.all("--file")).toEqual(["a", "--json"]);
  expect(flags.value("--file")).toBe("--json");
  expect(flags.value("--id")).toBeUndefined();
  expect(flags.value("--none")).toBeUndefined();
});

test("finds only what the table itself holds", () => {
  expect(lookUp({ a: 1 }, "a")).toBe(1);
  expect(lookUp({ a: 1 }, "b")).toBeUndefined();
  expect(lookUp({ a: 1 }, "constructor")).toBeUndefined();
});

test("optionValue gives the word after an option", () => {
  expect(optionValue(["--file", "a.ts", "--json"], "--file")).toBe("a.ts");
  for (const args of [[], ["--file"], ["--file", ""]]) {
    expect(optionValue(args, "--file")).toBeUndefined();
  }
});
