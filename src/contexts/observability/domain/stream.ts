/** What an agent's terminal showed, line by line. Pure (F1). */
export interface Pane {
  readonly id: string;
  readonly team: string;
  readonly agent: string;
}

export interface StreamLine {
  readonly timestamp: string;
  readonly content: string;
}

export interface StreamConfig {
  readonly capture_interval_seconds: number;
  readonly max_lines: number;
}

export const DEFAULT_STREAM_CONFIG: StreamConfig = { capture_interval_seconds: 1, max_lines: 1000 };
export const PANE_FORMAT = "#{pane_id}|#{window_name}|#{pane_title}";

/** Names become file names: whatever does not fit in one becomes a dash. */
const fileName = (name: string): string =>
  name.replace(/[^\w.-]+/g, "-").replace(/^[.-]+/, "") || "unnamed";
export const isStreamName = (name: string): boolean => name === fileName(name);

/** The panes of Claude teams: their windows are called `claude-<team>` or `claude-<team>-<n>`. */
export function claudePanes(listing: string, team?: string): readonly Pane[] {
  return listing
    .split("\n")
    .map((row) => row.split("|"))
    .filter(([id, window = ""]) => id && window.startsWith("claude-"))
    .map(([id = "", window = "", ...title]) => ({
      id,
      team: fileName(window.replace(/^claude-/, "").replace(/-\d+$/, "")),
      agent: fileName(title.join("|") || id),
    }))
    .filter((pane) => !team || pane.team === team);
}

/** The lines of a screen without the empty rest below the last one. */
export const screenLines = (screen: string): readonly string[] =>
  screen.trimEnd() === "" ? [] : screen.trimEnd().split("\n");

/**
 * The lines that came since the last look. The screen starts with the end of what is known, as long
 * as not more than a screen went by.
 */
export function newLines(known: readonly string[], screen: readonly string[]): readonly string[] {
  for (let from = Math.max(0, known.length - screen.length); from < known.length; from++) {
    const shared = known.length - from;
    if (known.slice(from).every((line, i) => line === screen[i])) return screen.slice(shared);
  }
  return screen;
}

export function parseStream(jsonl: string): readonly StreamLine[] {
  return jsonl
    .split("\n")
    .filter(Boolean)
    .flatMap((row) => {
      try {
        const { timestamp, content } = JSON.parse(row);
        return typeof content === "string" ? [{ timestamp: String(timestamp ?? ""), content }] : [];
      } catch {
        return [];
      }
    });
}

export const renderStream = (lines: readonly StreamLine[]): string =>
  lines.map((line) => `${JSON.stringify(line)}\n`).join("");
