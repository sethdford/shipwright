import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { IssueText } from "../domain/features";

interface RawIssue {
  readonly title?: unknown;
  readonly body?: unknown;
  readonly labels?: unknown;
}

const listOf = (raw: unknown): readonly unknown[] => {
  if (typeof raw === "string") return raw.split(",");
  return Array.isArray(raw) ? raw : [];
};

function labelsOf(raw: unknown): string[] {
  return listOf(raw)
    .map((l) => (typeof l === "string" ? l : (l as { name?: unknown } | null)?.name))
    .filter((l): l is string => typeof l === "string" && l.trim() !== "")
    .map((l) => l.trim());
}

function fromJson(raw: string): IssueText | null {
  try {
    const { title, body, labels } = JSON.parse(raw) as RawIssue;
    if (typeof title !== "string") return null;
    return { title, body: typeof body === "string" ? body : "", labels: labelsOf(labels) };
  } catch {
    return null;
  }
}

/** An issue typed on the command line: its text, or JSON with `title`, `body` and `labels`. */
export function parseIssueText(raw: string): IssueText {
  const text = raw.trim();
  const parsed = text.startsWith("{") ? fromJson(text) : null;
  if (parsed) return parsed;
  const [title = "", ...rest] = text.split("\n");
  return { title, body: rest.join("\n").trim(), labels: [] };
}

/** An issue on GitHub by its number, or null when it can't be read. */
export async function readIssue(ws: WorkspaceStore, number: string): Promise<IssueText | null> {
  const res = await ws.run(["gh", "issue", "view", number, "--json", "title,body,labels"]);
  return res.exitCode === 0 ? fromJson(res.stdout) : null;
}
