/**
 * The runs of the story cost money "today", and Shipwright's day is the UTC day. So they start an
 * hour ago, or when today began if that is later, and all of them have to lie in the past.
 */
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** From the first event of the story to its last, with some room. */
const STORY_MS = 330_000;

export const dayOf = (now: number): number => Math.floor(now / DAY_MS);

export function storyStart(now: number): { readonly from: number; readonly waitMs: number } {
  // The daemon of the story starts one second before its first run.
  const from = Math.max(now - HOUR_MS, dayOf(now) * DAY_MS + 1000);
  return { from, waitMs: Math.max(0, from + STORY_MS - now) };
}
