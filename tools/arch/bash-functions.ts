import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMENT, FOR_PEOPLE, isScript, LISTS, TESTS } from "./bash-reachability";
import { ROOT, trackedFiles } from "./rule-catalog";

/**
 * Every bash function under scripts/ must be called by something that runs (ADR-0068). The scripts
 * that stay are libraries, and the port to TypeScript left functions in them that only their own
 * tests called. A name in a comment, a test, a page or a list doesn't count as a call.
 */

interface BashFunction {
  readonly file: string;
  readonly name: string;
  readonly words: ReadonlySet<string>;
}

/** A word before a variable, as in `run_$step`, stands for every function whose name starts so. */
const WORD = /[A-Za-z_]\w*(?:(?<=[a-z]_)\$(?=[A-Za-z{]))?/g;
const START = /^(\s*)(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*[{(]/;

const wordsIn = (text: string): ReadonlySet<string> => new Set(text.match(WORD) ?? []);
const calls = (words: ReadonlySet<string>) => {
  const starts = [...words].filter((word) => word.endsWith("$")).map((word) => word.slice(0, -1));
  return ({ name }: BashFunction) =>
    words.has(name) || starts.some((start) => name.startsWith(start));
};
const withoutComments = (lines: readonly string[]) => lines.filter((line) => !COMMENT.test(line));

/** Where the function that starts at `from` ends: the first `}` or `)` as far in as its name. */
function lastLine(lines: readonly string[], from: number, indent: string): number {
  if (/[})]\s*(?:#.*)?$/.test(lines[from] ?? "")) return from;
  const end = lines.findIndex(
    (line, i) => i > from && line.startsWith(indent) && /^[})]/.test(line.slice(indent.length)),
  );
  return end === -1 ? lines.length - 1 : end;
}

/** A script's functions, and the words of the code that runs when the script is started or sourced. */
export function partsOf(file: string, text: string) {
  const lines = text.split("\n");
  const functions: BashFunction[] = [];
  const top: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const [, indent, name] = START.exec(lines[i] ?? "") ?? [];
    if (indent === undefined || name === undefined) {
      top.push(lines[i] ?? "");
      continue;
    }
    const end = lastLine(lines, i, indent);
    const first = (lines[i] ?? "").replace(name, "");
    const body = withoutComments([first, ...lines.slice(i + 1, end + 1)]);
    functions.push({ file, name, words: wordsIn(body.join("\n")) });
    i = end;
  }
  return { functions, words: wordsIn(withoutComments(top).join("\n")) };
}

/** The functions that nothing running calls, as `file#name`. */
export function unusedFunctions(texts: ReadonlyMap<string, string>): string[] {
  let left: BashFunction[] = [];
  const queue: ReadonlySet<string>[] = [];
  for (const [file, text] of texts) {
    if (TESTS.test(file) || LISTS.test(file) || file in FOR_PEOPLE) continue;
    if (isScript(file)) {
      const parts = partsOf(file, text);
      left.push(...parts.functions);
      queue.push(parts.words);
    } else queue.push(wordsIn(withoutComments(text.split("\n")).join("\n")));
  }
  for (let words = queue.pop(); words !== undefined; words = queue.pop()) {
    const isCalled = calls(words);
    queue.push(...left.filter(isCalled).map((f) => f.words));
    left = left.filter((f) => !isCalled(f));
  }
  return left.map((f) => `${f.file}#${f.name}`).sort();
}

export async function scan(root = ROOT): Promise<string[]> {
  const files = (await trackedFiles(root)).filter((f) =>
    /(?:\.(?:sh|ts|tsx|mjs|js|ya?ml|json)|\/[\w-]+)$/.test(f),
  );
  const texts = new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
  return unusedFunctions(texts).map(
    (f) =>
      `BASH-UNUSED ${f} — nothing that runs calls this function. Delete it with its tests (ADR-0068).`,
  );
}

if (import.meta.main) {
  const found = await scan();
  for (const line of found) console.error(line);
  process.exit(found.length ? 1 : 0);
}
