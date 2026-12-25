/** Pure F1 digit grouping for token counts in the text dashboard; locale-independent. */
export function formatCount(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
