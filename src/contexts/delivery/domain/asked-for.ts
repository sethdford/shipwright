/**
 * What a change does, each part with the words that asked for it (ADR-0105). Reviewers go from a requirement
 * to the code, so they miss what the code does beyond the requirements. This map goes the other way. The idea
 * is from hivemill (MIT): a part that nobody asked for is refused, and a quote counts only when it is real.
 */

import { isTestPath } from "../../../shared/kernel/test-path";
import { oneLine, trimChars } from "../../../shared/kernel/text";
import { parseDiffFiles } from "./test-gaming";

/** Part of the reviewer's instructions. What it answers is read by {@link readChangeMap}. */
export const ASKED_FOR_RULE = [
  "Before the verdict, list what the change does. Write one line for each behaviour that the diff adds, changes or removes, without its tests and docs, in one of these forms:",
  'CHANGE: <file> | <what it does> | ASKED: "<the exact words of the goal, the issue or a person\'s message that ask for it>"',
  "CHANGE: <file> | <what it does> | NEEDED: <why the part that was asked for does not work without it>",
  "CHANGE: <file> | <what it does> | UNASKED: <what a user or a caller would notice>",
  "An agent wrote the plan, so words of the plan ask for nothing. When you are not sure, write NEEDED. Do not tag an UNASKED line as blocking: Shipwright sends it back itself.",
].join("\n");

type Reason = "ASKED" | "NEEDED" | "UNASKED";

interface MappedChange {
  readonly file: string;
  readonly what: string;
  readonly reason: Reason;
  /** The quote, or why the change is needed or noticed. */
  readonly because: string;
}

const START = "CHANGE:";
const REASON = /\| ?(ASKED|NEEDED|UNASKED):/;
const MAX_TEXT = 200;
const MAX_ITEMS = 10;

const clean = (text: string): string => oneLine(text.replaceAll("`", ""), MAX_TEXT);

function readLine(line: string): MappedChange | null {
  const text = trimChars(line, "-*> \t`");
  if (!text.startsWith(START)) return null;
  const [change = "", reason, because = ""] = text.slice(START.length).split(REASON);
  const bar = change.indexOf("|");
  const [file, what] = [clean(change.slice(0, Math.max(bar, 0))), clean(change.slice(bar + 1))];
  if (!file || !what || !reason || !clean(because)) return null;
  return { file, what, reason: reason as Reason, because: clean(because) };
}

export const readChangeMap = (report: string): readonly MappedChange[] =>
  report.split("\n").flatMap((line) => readLine(line) ?? []);

/** Case, quotation marks, markdown and line breaks don't make other words. */
const words = (text: string): string =>
  trimChars(
    text
      .toLowerCase()
      .replace(/["'“”‘’`*_]/g, "")
      .replace(/\s+/g, " "),
    " .…",
  );

/** One word proves nothing: nearly every request holds "the". */
function isQuoteOf(request: string, quote: string): boolean {
  const said = words(quote);
  return said.includes(" ") && words(request).includes(said);
}

/** Code files of the diff; tests and prose follow from the code they are about. */
function codeFilesOf(diff: string): string[] {
  const isCode = (path: string) => !isTestPath(path) && !/\.(?:mdx?|txt|lock|snap)$/.test(path);
  return parseDiffFiles(diff)
    .map((f) => f.path)
    .filter(isCode);
}

export interface AskedFor {
  /** What the reviewer says nobody asked for. */
  readonly unasked: readonly string[];
  /** Where the map proves nothing. It stops no change; a person can look there. */
  readonly unclear: readonly string[];
}

const sayChange = (c: MappedChange): string => `${c.file}: ${c.what}`;

/** Checks the reviewer's map against the request and the diff. The request is never the plan. */
export function judgeChangeMap(report: string, request: string, diff: string): AskedFor {
  const map = readChangeMap(report);
  if (map.length === 0) {
    return { unasked: [], unclear: ["the review does not say who asked for each part"] };
  }
  const misquoted = map.filter((c) => c.reason === "ASKED" && !isQuoteOf(request, c.because));
  const named = new Set(map.map((c) => c.file));
  const missing = codeFilesOf(diff).filter((path) => !named.has(path));
  return {
    unasked: map
      .filter((c) => c.reason === "UNASKED")
      .map((c) => `${sayChange(c)} (${c.because})`)
      .slice(0, MAX_ITEMS),
    unclear: [
      ...misquoted.map((c) => `${sayChange(c)}: the request does not hold the quoted words`),
      ...missing.map((path) => `${path}: the review does not say what its change is for`),
    ].slice(0, MAX_ITEMS),
  };
}

/** What the engineer is told to do about it. */
export const unaskedFailure = (unasked: readonly string[]): string =>
  `The change does something that nobody asked for. Take out these parts and leave the rest as it is. Keep one only if what was asked for does not work without it, and say why in a comment in the code: ${unasked.join("; ")}`;

/** For the pull request. Indented as code, so that the reviewer's words can mention nobody. */
export function askedForSection({ unasked, unclear }: AskedFor): string {
  const list = (title: string, items: readonly string[]): string[] =>
    items.length > 0 ? [title, "", ...items.map((item) => `    - ${item}`), ""] : [];
  const lines = [
    ...list("The review says that nobody asked for this:", unasked),
    ...list("Nobody could check who asked for this:", unclear),
  ];
  return lines.length > 0 ? ["## Did Somebody Ask For It?", ...lines].join("\n").trim() : "";
}
