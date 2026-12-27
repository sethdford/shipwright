/** The values `checkpoint save` must be able to read before it writes anything. */
import { readTestsPassing } from "./tests-passing-arg";

export type SaveArgs =
  { ok: true; passing: boolean; iteration: number } | { ok: false; refusal: string };

const OPTION = "--iteration";

/** Left out means 0. A bare option reads as the empty word, which is refused. */
function iterationWord(args: readonly string[]): string {
  const at = args.findIndex((a) => a === OPTION || a.startsWith(`${OPTION}=`));
  if (at < 0) return "0";
  const arg = args[at] ?? "";
  return arg === OPTION ? (args[at + 1] ?? "") : arg.slice(OPTION.length + 1);
}

export function readSaveArgs(args: readonly string[]): SaveArgs {
  const tests = readTestsPassing(args);
  if (!tests.ok) {
    const refusal = `Invalid --tests-passing value: "${tests.value}" (use true or false)`;
    return { ok: false, refusal };
  }
  const word = iterationWord(args);
  const iteration = Number(word);
  if (!/^\d+$/.test(word) || !Number.isSafeInteger(iteration)) {
    const refusal = `Invalid --iteration value: "${word}" (use a whole number, 0 or more)`;
    return { ok: false, refusal };
  }
  return { ok: true, passing: tests.passing, iteration };
}
