/** Pure F1 digit grouping for token counts in the text dashboard; locale-independent. */
export function formatCount(n: number): string {
  const digits = String(Math.abs(Math.trunc(n)));
  const groups: string[] = [];
  for (let end = digits.length; end > 0; end -= 3) {
    groups.unshift(digits.slice(Math.max(0, end - 3), end));
  }
  return (n <= -1 ? "-" : "") + groups.join(",");
}
