import type { WorkspaceStore } from "./ports";

type Files = Pick<WorkspaceStore, "appendText">;
type Home = Files & Pick<WorkspaceStore, "home" | "env">;

/** Adds one row to a file with one JSON object per line. Rows of other processes stay. */
export const appendRow = (ws: Files, path: string, row: unknown): Promise<void> =>
  ws.appendText(path, `${JSON.stringify(row)}\n`);

/** Where the events of every command and run go. */
export const eventLogPath = ({ home, env }: Pick<WorkspaceStore, "home" | "env">): string =>
  env.EVENTS_FILE?.trim() || `${home}/.shipwright/events.jsonl`;

/** Notes in the event log that something happened. A log that can't be written stops no command. */
export async function recordEvent(
  ws: Home,
  type: string,
  data: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const now = new Date();
  const when = { ts: now.toISOString(), ts_epoch: Math.floor(now.getTime() / 1000) };
  await appendRow(ws, eventLogPath(ws), { ...when, type, ...data }).catch(() => {});
}

/** An event as one line of the log, for the ports that take the time and the file from the caller. */
export const eventLine = (
  ts: string,
  type: string,
  fields: Readonly<Record<string, string | number>>,
): string => `${JSON.stringify({ ts, type, ...fields })}\n`;
