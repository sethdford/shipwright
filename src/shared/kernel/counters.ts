import type { WorkspaceStore } from "./ports";

type CounterStore = Pick<WorkspaceStore, "home" | "readText" | "writeText">;

function objectOf(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    const isObject = parsed && typeof parsed === "object" && !Array.isArray(parsed);
    return isObject ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Updates the counters in `~/.shipwright/<version>-telemetry.json`, which the dashboard's Frontier
 * page shows. `next` gets the count so far of any counter and gives the new values. Counting never
 * fails a command.
 */
export async function updateCounters(
  ws: CounterStore | undefined,
  version: string,
  next: (soFar: (name: string) => number) => Readonly<Record<string, unknown>>,
): Promise<void> {
  if (!ws?.home) return;
  const path = `${ws.home}/.shipwright/${version}-telemetry.json`;
  const current = objectOf(await ws.readText(path).catch(() => null));
  const soFar = (name: string) => {
    const value = current[name];
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  };
  const updated = { ...current, ...next(soFar), lastUpdatedAt: new Date().toISOString() };
  await ws.writeText(path, `${JSON.stringify(updated, null, 2)}\n`).catch(() => {});
}

/** Adds to counters. Nothing is written when there is nothing to add. */
export async function addCounts(
  ws: CounterStore | undefined,
  version: string,
  added: Readonly<Record<string, number>>,
): Promise<void> {
  const more = Object.entries(added).filter(([, n]) => n > 0);
  if (more.length === 0) return;
  await updateCounters(ws, version, (soFar) =>
    Object.fromEntries(more.map(([name, n]) => [name, soFar(name) + n])),
  );
}
