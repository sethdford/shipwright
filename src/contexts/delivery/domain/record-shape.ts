/** Says whether data that a program printed has the fields that a check reads. */

/**
 * "string", "number" or "boolean"; `["=", ...]` for one of some words; `[shape]` for a list; an object for
 * an object. A key that ends in "?" may be missing.
 */
export type Shape =
  | "string"
  | "number"
  | "boolean"
  | readonly ["=", ...string[]]
  | readonly [Exclude<Shape, string>]
  | { readonly [key: string]: Shape };

const isWords = (s: Shape): s is readonly ["=", ...string[]] => Array.isArray(s) && s[0] === "=";

function listProblem(value: unknown, item: Shape, at: string): string {
  if (!Array.isArray(value)) return `${at} must be a list`;
  for (const [i, v] of value.entries()) {
    const problem = shapeProblem(v, item, `${at}[${i}]`);
    if (problem) return problem;
  }
  return "";
}

type Fields = { readonly [key: string]: Shape };

function fieldsProblem(value: unknown, fields: Fields, at: string): string {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return `${at} must be an object`;
  const own = new Map<string, unknown>(Object.entries(value));
  for (const [key, inner] of Object.entries(fields)) {
    const name = key.replace(/\?$/, "");
    const v = own.get(name);
    if (v === undefined && name !== key) continue;
    const problem = shapeProblem(v, inner, `${at}.${name}`);
    if (problem) return problem;
  }
  return "";
}

/** The first field that is wrong, or "" when all are right. */
export function shapeProblem(value: unknown, shape: Shape, at: string): string {
  if (typeof shape === "string") {
    const right = typeof value === shape && (shape !== "number" || Number.isFinite(value));
    return right ? "" : `${at} must be a ${shape}`;
  }
  if (isWords(shape)) {
    const words = shape.slice(1);
    return words.includes(value as string) ? "" : `${at} must be one of ${words.join(", ")}`;
  }
  if (Array.isArray(shape)) return listProblem(value, shape[0] as Shape, at);
  return fieldsProblem(value, shape as Fields, at);
}
