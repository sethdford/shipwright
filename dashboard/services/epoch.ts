export function parseEpochSec(ts: string): number {
  if (!ts) return 0;
  try {
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  } catch {
    return 0;
  }
}
