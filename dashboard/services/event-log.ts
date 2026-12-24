import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DaemonEvent } from "../types/index.js";

/** Largest tail of the log that is read, so a long-lived one cannot stall the server. */
const MAX_BYTES = 4 * 1024 * 1024;

export const eventLogPath = (home: string): string => join(home, ".shipwright", "events.jsonl");

/** The objects of a JSON-lines text. A line that is cut or broken is left out. */
export function parseJsonLines(text: string): Record<string, unknown>[] {
  return text.split("\n").flatMap((line) => {
    try {
      const value: unknown = line.trim() ? JSON.parse(line) : null;
      return value && typeof value === "object" ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

/** The older `events.jsonl` on its own, for when no feed (factory-feed.ts) has answered yet. */
export function readEventLog(file: string): DaemonEvent[] {
  try {
    if (!existsSync(file)) return [];
    return parseJsonLines(readFileSync(file, "utf-8").slice(-MAX_BYTES)) as DaemonEvent[];
  } catch {
    return [];
  }
}
