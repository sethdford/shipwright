// Reads the files behind the Quality tab. Read-only, no subprocesses: every source is a file that a
// shipwright command or the bash pipeline already writes. Missing or unreadable files read as
// empty, so the tab shows what exists and says what to run for the rest.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DaemonEvent } from "../types/index.js";
import { eventLogPath, parseJsonLines, readEventLog } from "./event-log.js";
import type { FactoryFeed } from "./factory-feed.js";
import { buildQualitySummary, type QualitySummary } from "./quality.js";

export interface QualityPaths {
  eventsFile: string;
  routingLog: string;
  verifierModel: string;
  scorecardFile: string;
}

/** Paths for a home directory and an optional SHIPWRIGHT_STATE_DIR (TypeScript commands use it). */
export function qualityPaths(home: string, stateDir?: string): QualityPaths {
  const legacy = join(home, ".shipwright");
  const state = stateDir?.startsWith("/") ? stateDir : legacy;
  return {
    eventsFile: eventLogPath(home),
    routingLog: join(state, "routing", "decisions.jsonl"),
    verifierModel: join(state, "verifier", "model.json"),
    scorecardFile: join(state, "scorecard.json"),
  };
}

function readText(path: string): string {
  try {
    return existsSync(path) ? readFileSync(path, "utf-8") : "";
  } catch {
    return "";
  }
}

function readJson(path: string): unknown {
  const text = readText(path);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function mtimeIso(path: string): string | null {
  try {
    return existsSync(path) ? statSync(path).mtime.toISOString() : null;
  } catch {
    return null;
  }
}

export function loadQualitySummary(
  paths: QualityPaths,
  windowDays: number,
  nowMs: number = Date.now(),
  events: readonly DaemonEvent[] = readEventLog(paths.eventsFile),
  /** The files of an older version count only for what shipwright did not tell. */
  told: Pick<FactoryFeed, "routing" | "verifier_model"> | null = null,
): QualitySummary {
  return buildQualitySummary({
    nowMs,
    windowDays,
    events: [...events],
    routing: told?.routing ? [...told.routing] : parseJsonLines(readText(paths.routingLog)),
    verifierModel: told?.verifier_model ?? readJson(paths.verifierModel),
    scorecard: readJson(paths.scorecardFile),
    scorecardSavedAt: mtimeIso(paths.scorecardFile),
  });
}

/** Window in days from a query value: 1 to 365, default 30. */
export function parseWindowDays(value: string | null): number {
  const n = value === null ? NaN : Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : 30;
}
