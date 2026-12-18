/** Ports for `shipwright regression` (F2 — application depends on ports only). */
import type { RegressionMetrics, RegressionThresholds } from "./domain/regression";

export interface BaselineHistoryEntry {
  readonly fileName: string;
  readonly isLatest: boolean;
  readonly metrics: RegressionMetrics;
}

export interface RegressionPort {
  ensureThresholds(defaultJson: string): Promise<void>;
  readThresholds(): Promise<RegressionThresholds>;
  collectMetrics(): Promise<RegressionMetrics>;
  saveBaseline(fileName: string, jsonText: string): Promise<string>;
  readLatestBaseline(): Promise<RegressionMetrics | null>;
  listHistory(limit: number): Promise<readonly BaselineHistoryEntry[]>;
  emitRegressionEvent(
    type: string,
    ts: string,
    fields: Readonly<Record<string, string | number>>,
    lineText: string,
  ): Promise<void>;
}
