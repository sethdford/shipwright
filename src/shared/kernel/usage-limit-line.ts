// The line `sw loop` and the pipeline print when a Claude session/usage limit stopped them (#119).
// The daemon pauses only on this line, never on free log text: an issue that quotes a limit
// message would otherwise pause it. Agent output is indented behind "Agent:", so it cannot forge it.
export const USAGE_LIMIT_MARK = "⏸ Claude usage limit:";

const MAX_CHARS = 300;
const MARKED = /^ {0,2}⏸ Claude usage limit: (.+)$/gm;

/** `⏸ Claude usage limit: <the model's message on one line>`, after `indent`. */
export function usageLimitLine(message: string, indent = ""): string {
  const text = message.replace(/\s+/g, " ").trim().slice(0, MAX_CHARS);
  return `${indent}${USAGE_LIMIT_MARK} ${text}`;
}

/** The message on the last usage-limit line in `log`, or null when there is none. */
export function usageLimitMarked(log: string): string | null {
  let last: string | null = null;
  for (const m of log.matchAll(MARKED)) last = m[1] ?? last;
  return last;
}
