/** Reads the small JSON files that Shipwright keeps, for the dashboard's scorecards. Node 22, no Bun APIs. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The object in this file, or an empty one when there is none that can be read. */
export function readJsonObject(path: string): Record<string, unknown> {
  try {
    const parsed: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The installed version of Shipwright, or the given one when package.json does not say. */
export function packageVersion(fallback: string): string {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const { version } = readJsonObject(join(root, "package.json"));
  return typeof version === "string" && version.length > 0 ? version : fallback;
}

export function readFileOr(path: string, fallback: string): string {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : fallback;
  } catch {
    return fallback;
  }
}
