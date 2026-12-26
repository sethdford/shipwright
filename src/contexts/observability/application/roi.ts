/** Application use case for `shipwright roi` (F2: ports only). */
import {
  computeModelRoi,
  parseRoiArgs,
  renderModelRoiTable,
  renderRoiHelp,
} from "../domain/model-roi";
import type { DoraStore } from "../ports";

export interface RoiIO {
  out(line: string): void;
  err(line: string): void;
}

export async function runRoi(
  args: readonly string[],
  store: DoraStore,
  io: RoiIO,
): Promise<number> {
  const parsed = parseRoiArgs(args);
  if (!parsed.ok) {
    io.err(`✗ ${parsed.error}`);
    return 1;
  }
  if (parsed.kind === "help") {
    io.out(renderRoiHelp());
    return 0;
  }
  const events = (await store.hasEventsSource()) ? await store.readEvents() : [];
  const now = store.now();
  const report = computeModelRoi(
    events,
    parsed.request.days,
    Math.floor(now.getTime() / 1000),
    now.toISOString().replace(/\.\d{3}Z$/, "Z"),
  );
  io.out(parsed.request.json ? JSON.stringify(report, null, 2) : renderModelRoiTable(report));
  return 0;
}
