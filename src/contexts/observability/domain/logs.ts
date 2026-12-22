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

const NEEDS = { "--pane": "an agent name", "--grep": "a pattern" } as const;

export function parseLogsArgs(args: readonly string[]): ParseLogsResult {
  let team: string | null = null;
  const values = { "--pane": null as string | null, "--grep": null as string | null };
  let follow = false;
  let capture = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--help" || arg === "-h") return { ok: true, kind: "help" };
    if (arg === "--capture") capture = true;
    else if (arg === "--follow" || arg === "-f") follow = true;
    else if (arg === "--pane" || arg === "--grep") {
      const value = args[++i];
      if (!value) return { ok: false, error: `${arg} requires ${NEEDS[arg]}`, showUsage: false };
      values[arg] = value;
    } else if (arg.startsWith("-")) {
      return { ok: false, error: `Unknown option: ${arg}`, showUsage: true };
    } else team = arg;
  }
  const { "--pane": pane, "--grep": grep } = values;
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
