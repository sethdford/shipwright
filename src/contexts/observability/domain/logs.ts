/** Pure domain logic for `shipwright logs`. */

export interface LogsRequest {
  readonly team: string | null;
  readonly pane: string | null;
  readonly grep: string | null;
  readonly follow: boolean;
  readonly capture: boolean;
}

export type ParseLogsResult =
  | { readonly ok: true; readonly kind: "help" }
  | { readonly ok: true; readonly kind: "run"; readonly request: LogsRequest }
  | { readonly ok: false; readonly error: string; readonly showUsage: boolean };

function takeFlagValue(
  args: readonly string[],
  index: number,
  message: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  const value = args[index + 1];
  if (!value) return { ok: false, error: message };
  return { ok: true, value };
}

export function parseLogsArgs(args: readonly string[]): ParseLogsResult {
  let team: string | null = null;
  let pane: string | null = null;
  let grep: string | null = null;
  let follow = false;
  let capture = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--help" || arg === "-h") return { ok: true, kind: "help" };
    if (arg === "--capture") {
      capture = true;
    } else if (arg === "--follow" || arg === "-f") {
      follow = true;
    } else if (arg === "--pane") {
      const taken = takeFlagValue(args, i, "--pane requires an agent name");
      if (!taken.ok) return { ok: false, error: taken.error, showUsage: false };
      pane = taken.value;
      i++;
    } else if (arg === "--grep") {
      const taken = takeFlagValue(args, i, "--grep requires a pattern");
      if (!taken.ok) return { ok: false, error: taken.error, showUsage: false };
      grep = taken.value;
      i++;
    } else if (arg.startsWith("-")) {
      return { ok: false, error: `Unknown option: ${arg}`, showUsage: true };
    } else {
      team = arg;
    }
  }
  return { ok: true, kind: "run", request: { team, pane, grep, follow, capture } };
}

export function isClaudeWindow(windowName: string): boolean {
  return /claude/i.test(windowName);
}

export function sanitizeLogName(raw: string): string {
  return raw.replaceAll("/", "-");
}

export function formatCaptureTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

export function formatLogTime(mtimeMs: number): string {
  const d = new Date(mtimeMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export interface GrepMatch {
  readonly lineNumber: number;
  readonly line: string;
}

/** Matches lines using regex (falling back to literal substring if pattern is invalid regex). */
export function grepContent(content: string, pattern: string): readonly GrepMatch[] {
  let matcher: (line: string) => boolean;
  try {
    const re = new RegExp(pattern);
    matcher = (line) => re.test(line);
  } catch {
    matcher = (line) => line.includes(pattern);
  }
  const lines = content.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const out: GrepMatch[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (matcher(line)) out.push({ lineNumber: i + 1, line });
  }
  return out;
}

export function countLines(content: string): number {
  if (content.length === 0) return 0;
  const parts = content.split("\n");
  return content.endsWith("\n") ? parts.length - 1 : parts.length;
}
