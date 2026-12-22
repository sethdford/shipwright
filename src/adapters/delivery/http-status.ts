const TIMEOUT_MS = 10_000;

/** The status a URL answers a GET with, after redirects; null when it does not answer in time. */
export async function httpStatus(url: string): Promise<number | null> {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel();
    return res.status;
  } catch {
    return null;
  }
}
