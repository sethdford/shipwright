/** Trims `chars` from the end in linear time; `/x+$/` takes quadratic time on hostile input. */
export function trimEndChars(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

/** Trims `chars` from both ends in linear time. */
export function trimChars(text: string, chars: string): string {
  const head = trimEndChars(text, chars);
  let start = 0;
  while (start < head.length && chars.includes(head.charAt(start))) start++;
  return head.slice(start);
}

/** One pattern that matches any of `parts`. Each part stays readable on a line of its own. */
export function anyOf(parts: readonly RegExp[], flags = ""): RegExp {
  return new RegExp(parts.map((part) => part.source).join("|"), flags);
}

/** The word for a yes or no: `wordFor(passed, "PASS", "FAIL")`. */
export function wordFor(yes: boolean, whenYes: string, whenNo: string): string {
  return yes ? whenYes : whenNo;
}

/** Seconds as "45s", "2m 5s" or "1h 1m 5s". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

/** The first `max` characters, with a note that says how much is missing. */
export const cut = (text: string, max: number): string =>
  text.length > max
    ? `${text.slice(0, max)}\n[cut here: ${text.length - max} more characters]`
    : text;

/** The text on one line, and cut with an ellipsis when it is longer than `max`. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** What a unified diff adds. A text that is no diff comes back as it is. */
export function addedText(diff: string): string {
  const lines = diff.split(/\r?\n/);
  if (!lines.some((line) => /^(\+\+\+|@@) /.test(line))) return diff;
  return lines
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join("\n");
}

/** The block of code from the brace at `open` to the one that closes it, or to the end. */
export function braceBlock(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

/** A name for ids and file names: small letters, digits and dashes. */
export const slugOf = (text: string, max = 32): string =>
  trimChars(text.toLowerCase().replace(/[^a-z0-9]+/g, "-"), "-").slice(0, max);
