import { expect, test } from "bun:test";
import { err, ok } from "../../shared/kernel/result";
import { withLabels as using } from "./gh-missing-label";

type Gh = Parameters<typeof using>[1];
const withLabels = (gh: Gh, args: readonly string[]) =>
  using(args, gh, (flags) => gh(["make", "label", ...flags]));

/** A `gh` for a repository that has only the labels `known`. */
function repository(...known: string[]) {
  const calls: string[] = [];
  const gh = async (args: readonly string[]) => {
    calls.push(args.join(" "));
    if (args[0] === "make") known.push(args[2] ?? "");
    const named = args.filter((_, i) => args[i - 1]?.endsWith("-label"));
    const unknown = named.find((name) => !known.includes(name));
    if (unknown === undefined) return ok("done");
    return err({ kind: "failed" as const, message: `failed to update: '${unknown}' not found` });
  };
  return { calls, gh };
}
const edit = (...flags: string[]) => ["edit", "7", ...flags];

test("a label to put on is made first; one to take off that nobody made is left out", async () => {
  const { calls, gh } = repository("shipwright");
  const add = ["--add-label", "pipeline/failed"];
  const remove = ["--remove-label", "in-progress", "--remove-label", "shipwright"];
  expect(await withLabels(gh, edit(...add, ...remove))).toEqual(ok("done"));
  expect(calls).toHaveLength(4);
  expect(calls[1]).toStartWith("make label pipeline/failed --color B60205");
  expect(calls[3]).toBe("edit 7 --add-label pipeline/failed --remove-label shipwright");
  expect(await withLabels(gh, edit("--remove-label", "in-progress"))).toEqual(ok(""));
});

test("another failure is not about a label, and no label is made twice", async () => {
  const refuse = (message: string) => {
    const calls: string[] = [];
    const gh = async (args: readonly string[]) => {
      calls.push(args.join(" "));
      return args[0] === "make" ? ok("") : err({ kind: "failed" as const, message });
    };
    return { calls, gh };
  };
  for (const [message, count] of [
    ["HTTP 403", 1],
    ["'someone' not found", 1],
    ["'a' not found", 3],
  ] as const) {
    const { calls, gh } = refuse(message);
    expect((await withLabels(gh, edit("--add-label", "a"))).ok).toBe(false);
    expect(calls).toHaveLength(count);
  }
});
