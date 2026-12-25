import { markedLine } from "./marked-line";

// The line `sw loop` and the pipeline print when a Claude session/usage limit stopped them (#119).
// The daemon pauses only on this line, never on free log text: an issue that quotes a limit
// message would otherwise pause it.
export const USAGE_LIMIT_MARK = "⏸ Claude usage limit:";

const marked = markedLine(USAGE_LIMIT_MARK);

/** `⏸ Claude usage limit: <the model's message on one line>`, after `indent`. */
export const usageLimitLine = marked.line;

/** The message on the last usage-limit line in `log`, or null when there is none. */
export const usageLimitMarked = marked.last;
