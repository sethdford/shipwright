/** The words with which an engineer tells the build loop how it stands. */
import { trimEndChars } from "../../../shared/kernel/text";

const DONE = "LOOP_COMPLETE";
const NEGATED = /\b(?:not|no|never|without|cannot|until|unless|before)\b|n['’]t\b/i;

/** The marker opens the line (a sentence about it does not count) or ends it, and is not negated. */
function saysDone(line: string): boolean {
  const at = line.lastIndexOf(DONE);
  if (at === -1) return false;
  const before = line.slice(0, at);
  const after = line.slice(at + DONE.length);
  if (!/\w/.test(before)) return !/^[`*"']*\s[a-z]/.test(after);
  const sentence = before.split(/[.!?;:,—]\s/).at(-1) ?? "";
  return !/\w/.test(after) && !NEGATED.test(sentence);
}

/**
 * Whether the agent says that it is done. It also names the marker to say the opposite: "two tests fail,
 * so this is not `LOOP_COMPLETE`" once sent a change that its author called unfinished to the critic.
 */
export const hasCompletionSignal = (text: string): boolean => text.split("\n").some(saysDone);

/** Text for a later prompt: it must not carry a marker that ends a loop. */
export const withoutLoopMarkers = (text: string): string =>
  text.replace(/\b(?:LOOP_COMPLETE|ALREADY_DONE:?|LOCKED_TEST_WRONG:?)/g, "").trim();

/** The evidence after an `ALREADY_DONE:` line start (goal met before any change), or null. */
export function alreadyDoneEvidence(text: string): string | null {
  const m = /^[ \t>*`]{0,4}ALREADY_DONE:[ \t]{0,4}([^\n]{1,300})/m.exec(text);
  const evidence = trimEndChars(m?.[1] ?? "", "`").trim();
  return evidence ? evidence : null;
}
