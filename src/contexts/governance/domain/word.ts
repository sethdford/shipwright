/** Names in a line of code. A name with its owner, such as `console.log`, is one word. */
const WORD = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g;

export const wordsOf = (line: string): ReadonlySet<string> => new Set(line.match(WORD) ?? []);

/** Whether the line holds the word by itself, and not as a part of a longer name. */
export function holdsWord(line: string, word: string): boolean {
  for (let at = line.indexOf(word); at >= 0; at = line.indexOf(word, at + 1)) {
    const around = `${line[at - 1] ?? " "}${line[at + word.length] ?? " "}`;
    if (!/[\w$]/.test(around)) return true;
  }
  return false;
}
