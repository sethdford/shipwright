import {
  computeAiMetrics,
  computeDoraWindow,
  computeDxMetrics,
  type DoraRequest,
} from "../domain/dora";
import {
  formatUtcWeekday,
  renderAiMetrics,
  renderDoraComparison,
  renderDoraDashboard,
  renderDoraExport,
  renderDoraTrends,
  renderDxMetrics,
} from "../domain/dora-render";
import type { DoraStore } from "../ports";

export async function runDora(store: DoraStore, request: DoraRequest): Promise<string> {
  const now = store.now();
  const nowEpoch = Math.floor(now.getTime() / 1000);
  const [hasEvents, events] = await Promise.all([store.hasEventsSource(), store.readEvents()]);
  switch (request.subcommand) {
    case "show": {
      const current = computeDoraWindow(events, nowEpoch, 7, 0);
      const previous = computeDoraWindow(events, nowEpoch, 7, 7);
      return renderDoraDashboard(current, previous);
    }
    case "dx":
      return renderDxMetrics(computeDxMetrics(events), hasEvents);
    case "ai":
      return renderAiMetrics(computeAiMetrics(events), hasEvents);
    case "trends": {
      const rows = Array.from({ length: request.days }, (_, day) => ({
        dayLabel: formatUtcWeekday(nowEpoch - day * 86_400),
        metrics: computeDoraWindow(events, nowEpoch, 1, day),
      }));
      return renderDoraTrends(request.days, rows, hasEvents);
    }
    case "compare": {
      const current = computeDoraWindow(events, nowEpoch, request.currentDays, 0);
      const previous = computeDoraWindow(
        events,
        nowEpoch,
        request.previousDays,
        request.currentDays,
      );
      return renderDoraComparison(request.currentDays, request.previousDays, current, previous);
    }
    case "export": {
      const current = computeDoraWindow(events, nowEpoch, 7, 0);
      const previous = computeDoraWindow(events, nowEpoch, 7, 7);
      return renderDoraExport(current, previous, `${now.toISOString().slice(0, 19)}Z`);
    }
  }
}
