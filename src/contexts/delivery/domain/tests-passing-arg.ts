/** What `checkpoint save` was told about the tests; a refusal carries the word it could not read. */
export type TestsPassingArg = { ok: true; passing: boolean } | { ok: false; value: string };

const OPTION = "--tests-passing";

export function readTestsPassing(args: readonly string[]): TestsPassingArg {
  const at = args.findIndex((a) => a === OPTION || a.startsWith(`${OPTION}=`));
  if (at < 0) return { ok: true, passing: false };
  const arg = args[at] ?? "";
  const next = args[at + 1];
  const bare = next === undefined || next.startsWith("--") ? "true" : next;
  const value = arg === OPTION ? bare : arg.slice(OPTION.length + 1);
  if (value !== "true" && value !== "false") return { ok: false, value };
  return { ok: true, passing: value === "true" };
}
