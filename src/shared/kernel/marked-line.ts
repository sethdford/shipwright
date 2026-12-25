/**
 * One line that a pipeline prints for the daemon that reads its log. Only a line that starts with
 * the mark counts: agent output is indented behind "Agent:", so it cannot forge one. Pure (F1).
 */
const MAX_CHARS = 300;

export interface MarkedLine {
  /** `<mark> <text on one line>`, after `indent`. */
  readonly line: (text: string, indent?: string) => string;
  /** The text of the last such line in `log`, or null when there is none. */
  readonly last: (log: string) => string | null;
}

export function markedLine(mark: string): MarkedLine {
  return {
    line: (text, indent = "") =>
      `${indent}${mark} ${text.replace(/\s+/g, " ").trim().slice(0, MAX_CHARS)}`,
    last: (log) => {
      const start = `${mark} `;
      const found = log
        .split("\n")
        .map((line) => line.replace(/^ {0,2}/, ""))
        .findLast((line) => line.startsWith(start) && line.length > start.length);
      return found?.slice(start.length) ?? null;
    },
  };
}
