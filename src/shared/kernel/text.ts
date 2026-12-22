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
