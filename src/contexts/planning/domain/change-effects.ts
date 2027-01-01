/**
 * Whether a change may write, send or start something, or touches code that does. A replay of #9205, which
 * only reads a log, waited for a person because its issue names a file with "post" in it (ADR-0061).
 *
 * It is made to say yes when in doubt: it reads whole hunks, so a condition around a call, a retry count
 * and a removed guard count too. Only an answer of no takes a question away.
 */

import { isTestPath } from "../../../shared/kernel/test-path";

/** Beginnings of the words in names, commands and queries that do something outside the function. */
const EFFECTS = [
  "alter append attempt bill book call charg clos commit copy cp creat curl delet deploy dispatch drop",
  "emit enqueue exec fetch grant incr insert install invok kill launch merg mkdir mov mutat mv notif open",
  "patch pay persist post publish push put queue refund regist remov renam request reserv retr rm run sav",
  "schedul send sent spawn start stop subscri tee touch transfer trigger truncat unlink updat upload",
  "upsert webhook withdr writ",
]
  .join(" ")
  .split(" ");

/** What keeps an operation from happening twice; taking it away matters as much as a new write. */
const GUARDS = ["already", "dedup", "exist", "fence", "idempot", "lock", "once", "seen"];

/** State that is kept: `store` alone is mostly a noun, `set` mostly the collection. */
const SETS_STATE = /\bstore\w*\(|\.set\(|\bset[A-Z]\w*\(|\$`/;
const OWN_FIELD = /\bthis\.#?\w+\s*(?:\+\+|--|[-+*/|&?]*=(?![=>]))/;
const SHELL_REDIRECT = />{1,2}\s*["'$\w./]/;
const SHELL_FILE = /\.(?:sh|bash|zsh|ya?ml)$|(?:^|\/)(?:Makefile|Dockerfile)$/;
const NOT_RUN = /^(?:(?:import|export)\b[^=(;]*;?$|\/\/|#(?:\s|$))/;
const IN_BLOCK_COMMENT = /^(?:\/\*|\*(?:\s|\/|$))/;

/** The part of a line that runs: a comment in front of a call hides nothing. */
function runnable(line: string): string {
  const code = line.slice(1).trim();
  if (NOT_RUN.test(code)) return "";
  if (!IN_BLOCK_COMMENT.test(code)) return code;
  const end = code.indexOf("*/");
  return end < 0 ? "" : code.slice(end + 2);
}

/** The words of a line, with `writeFileSync` and `create_issue` taken apart. */
const wordsOf = (line: string): readonly string[] =>
  (line.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g) ?? []).map((w) => w.toLowerCase());

const startsWithOne = (word: string, stems: readonly string[]): boolean =>
  stems.some((stem) => word.startsWith(stem));

function hasEffect(line: string, path: string): boolean {
  const code = runnable(line);
  if (
    SETS_STATE.test(code) ||
    OWN_FIELD.test(code) ||
    (SHELL_FILE.test(path) && SHELL_REDIRECT.test(code))
  )
    return true;
  const stems = line.startsWith("-") ? [...EFFECTS, ...GUARDS] : EFFECTS;
  return wordsOf(code).some((word) => startsWithOne(word, stems));
}

interface FileChange {
  readonly path: string;
  readonly lines: readonly string[];
}

const pathOf = (part: string): string => {
  const names = part.split("\n", 1)[0] ?? "";
  return names.slice(names.lastIndexOf(" b/") + 3);
};

/** One entry per file of a git diff: its path before and after, and the lines of its hunks. */
function filesOf(diff: string): readonly FileChange[] {
  return diff
    .split(/^diff --git /m)
    .slice(1)
    .map((part) => {
      const [names = "", ...rest] = part.split("\n");
      const body = rest.join("\n").split(/^@@[^\n]*\n/m);
      return { path: pathOf(names), lines: body.slice(1).join("").split("\n") };
    });
}

/** Tests and Markdown do nothing in production. */
const isInert = (path: string): boolean => isTestPath(path) || /\.mdx?$/.test(path);

/** The change without its tests and its prose. A text that is no git diff stays as it is. */
export function productPart(diff: string): string {
  const parts = diff.split(/^(?=diff --git )/m);
  return parts.filter((p) => !p.startsWith("diff --git ") || !isInert(pathOf(p))).join("");
}

export function mayHaveEffects(diff: string): boolean {
  const files = filesOf(diff);
  if (files.length === 0) return true;
  return files.some(({ path, lines }) => {
    if (isInert(path)) return false;
    // A binary file, a mode change or a bare rename has no hunk to read.
    if (lines.every((l) => !l.trim())) return true;
    return lines.some((line) => hasEffect(line, path));
  });
}
