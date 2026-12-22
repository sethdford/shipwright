/**
 * Argument readers for MCP tools. A tool that was not given its input throws, which the server
 * returns as a tool error. It must never fall back to built-in sample data and report success.
 */
export type McpArgs = Record<string, unknown>;

function missing(name: string, kind: string): Error {
  return new Error(`nothing was checked: "${name}" is required (${kind})`);
}

export function needText(a: McpArgs, name: string): string {
  const v = a[name];
  if (typeof v !== "string" || v.trim() === "") throw missing(name, "non-empty string");
  return v;
}

export function needNumber(a: McpArgs, name: string): number {
  const v = a[name];
  if (typeof v !== "number" || !Number.isFinite(v)) throw missing(name, "number");
  return v;
}

export function needObject<T extends object>(a: McpArgs, name: string): T {
  const v = a[name];
  if (!v || typeof v !== "object" || Array.isArray(v)) throw missing(name, "object");
  return v as T;
}

export function needList<T>(a: McpArgs, name: string): readonly T[] {
  const v = a[name];
  if (!Array.isArray(v) || v.length === 0) throw missing(name, "non-empty array");
  return v as readonly T[];
}
