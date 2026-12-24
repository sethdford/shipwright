import { computeFleetMetrics } from "../domain/fleet-metrics";
import { renderFleetMetricsJson, renderFleetMetricsTable } from "../domain/fleet-render";
import type { FleetIO, FleetPort } from "../fleet-ports";

/** `shipwright fleet metrics`: the runs of the last days, from the run history. */
export async function showFleetMetrics(
  port: FleetPort,
  io: FleetIO,
  periodDays: number,
  json: boolean,
): Promise<number> {
  const events = await port.runEvents();
  if (events.length === 0) {
    io.err("✗ No runs are recorded on this machine yet");
    io.out("▸ Events are generated when running shipwright daemon or shipwright pipeline");
    return 1;
  }
  const report = computeFleetMetrics(events, periodDays, port.nowEpoch());
  if (!report) {
    io.out(`⚠ No events in the last ${periodDays} day(s)`);
    return 0;
  }
  io.out(json ? renderFleetMetricsJson(report) : renderFleetMetricsTable(report, port.nowIso()));
  return 0;
}
