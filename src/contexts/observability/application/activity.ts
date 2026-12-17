import {
  type ActivityRequest,
  computeActivityStats,
  latestEventPerAgent,
  matchesActivityFilter,
  parseHistoryCutoffEpoch,
} from "../domain/activity";
import {
  renderActivityAgents,
  renderActivityHistory,
  renderActivityLine,
  renderActivitySnapshot,
  renderActivityStats,
} from "../domain/activity-render";
import type { ActivityStore } from "../ports";

export type ActivityOutcome =
  | { readonly ok: true; readonly output?: string }
  | { readonly ok: false; readonly error: string };

export async function runActivity(
  store: ActivityStore,
  request: ActivityRequest,
  emit: (line: string) => void,
): Promise<ActivityOutcome> {
  if (request.subcommand === "watch") {
    emit("▸ Watching agent activity (Ctrl+C to stop)...");
    emit("");
    if (!(await store.hasEventsSource())) {
      emit("⚠ No events file yet (waiting for first pipeline run)...");
    }
    await store.watchEvents((ev) => {
      if (matchesActivityFilter(ev, request.filter)) emit(renderActivityLine(ev));
    });
    return { ok: true };
  }
  if (!(await store.hasEventsSource())) {
    return { ok: false, error: "No events yet" };
  }
  const all = await store.readEvents();
  const filtered = all.filter((ev) => matchesActivityFilter(ev, request.filter));
  switch (request.subcommand) {
    case "snapshot":
      return { ok: true, output: renderActivitySnapshot(latestEventPerAgent(filtered, true)) };
    case "history": {
      const cutoff = parseHistoryCutoffEpoch(
        request.range,
        Math.floor(store.now().getTime() / 1000),
      );
      const inRange = filtered.filter((ev) => ev.tsEpoch >= cutoff);
      return { ok: true, output: renderActivityHistory(request.range, inRange) };
    }
    case "stats":
      return { ok: true, output: renderActivityStats(computeActivityStats(filtered)) };
    case "agents":
      return { ok: true, output: renderActivityAgents(latestEventPerAgent(filtered, false)) };
  }
}
