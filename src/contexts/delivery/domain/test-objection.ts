/**
 * How an engineer objects to a locked acceptance test (ADR-0058). On sharkdp/fd two of five locked tests
 * could not be passed by any correct change. The agent said so three times, nobody read it, and the
 * circuit breaker ended the run.
 */
const MARK = "LOCKED_TEST_WRONG:";
const MAX_CHARS = 3_000;

/** What the build prompt says about it; nothing when no test is locked. */
export const objectionRule = (lockedTests: readonly string[]): readonly string[] =>
  lockedTests.length === 0
    ? []
    : [
        `If no correct change can make a locked acceptance test pass, do not edit it and do not bend the code to it. Make the rest work, then end your answer with \`${MARK} <the test, what it expects, and the file and line that show why no correct change can give that>\`. An independent reader checks the claim, so a test that is only hard to pass gains you nothing.`,
      ];

/** The objection in an agent's answer, on one line, or null. */
export function objectionIn(answer: string): string | null {
  const found = /^[ \t>*`]{0,4}LOCKED_TEST_WRONG:/m.exec(answer);
  if (!found) return null;
  const claim = answer.slice(found.index + found[0].length);
  const why = claim.replace(/\s+/g, " ").trim().slice(0, MAX_CHARS);
  return why || null;
}

/** The line `sw loop` ends with, so its caller knows why. The agent's own words are never at a line start. */
export const objectionLine = (why: string): string => `✗ ${MARK} ${why}`;

/** The objection that a finished loop printed, from its last `✗` line without the `✗`. */
export const objectionOf = (reason: string): string | undefined =>
  reason.startsWith(`${MARK} `) ? reason.slice(MARK.length + 1) : undefined;

/** What the next build is told about the reader's decision. */
export function decisionBrief(verdict: string, replaced: boolean): string {
  if (!verdict) return "";
  const outcome = replaced
    ? "An engineer before you objected to the first tests. An independent reader agreed, and they were written again. The tests above are the new ones."
    : "An engineer before you said that no correct change can pass these tests. An independent reader checked that and disagrees. Read why, then make them pass:";
  return replaced ? outcome : `${outcome}\n${verdict}`;
}
