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
