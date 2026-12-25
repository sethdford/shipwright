// The name of an issue on the dashboard. `5` is enough while one repository is at work; with several
// the feed calls it `acme/calc#5`, so that no button acts on the run of another repository.
import { isValidRepo, parseIssueNumber } from "./claims.js";

export type IssueRef = number | string;

/** Reads a name from a request or a page. Null for anything that is not one: it goes to commands. */
export function parseIssueRef(value: unknown): IssueRef | null {
  const text = typeof value === "string" ? value.trim().replace(/^#/, "") : value;
  if (typeof text !== "string" || !text.includes("#")) return parseIssueNumber(text);
  const [repo, number, ...rest] = text.split("#");
  const folder = /^\w[\w.-]*$/.test(repo);
  return (folder || isValidRepo(repo)) && parseIssueNumber(number) && !rest.length ? text : null;
}

/** The issue in `/api/<what>/<issue>/…`, where a name is percent-encoded. */
export function issueInPath(pathname: string, segment = 3): IssueRef | null {
  try {
    return parseIssueRef(decodeURIComponent(pathname.split("/")[segment] ?? ""));
  } catch {
    return null;
  }
}

export const issueNumber = (ref: unknown): number => Number(String(ref).split("#").at(-1));

/** `owner/name`, or undefined for an issue of the only repository. */
export function issueRepo(ref: IssueRef): string | undefined {
  const [repo, number] = String(ref).split("#");
  return number && isValidRepo(repo) ? repo : undefined;
}

export const issueLabel = (ref: IssueRef): string => (String(ref).includes("#") ? String(ref) : `#${ref}`);
