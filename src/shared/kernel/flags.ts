/** Reads the words of a command line. Pure (F1). Which words are allowed is checked before this. */
export interface Flags {
  has(...names: readonly string[]): boolean;
  /** The last value that was given for the option. */
  value(name: string): string | undefined;
  /** Every value that was given for the option. */
  all(name: string): readonly string[];
}

/** `valued` are the options that take the next word. Without a next word they are ignored. */
export function readFlags(args: readonly string[], valued: readonly string[]): Flags {
  const switches = new Set<string>();
  const values: (readonly [string, string])[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i] ?? "";
    const next = args[i + 1];
    if (!valued.includes(word)) switches.add(word);
    else if (next) {
      values.push([word, next]);
      i++;
    }
  }
  const all = (name: string) => values.filter(([n]) => n === name).map(([, value]) => value);
  return {
    has: (...names) => names.some((name) => switches.has(name)),
    value: (name) => all(name).at(-1),
    all,
  };
}

/** Looks a typed word up in a table: `constructor` and the like are in no table. */
export function lookUp<T>(table: Readonly<Record<string, T>>, word: string): T | undefined {
  return Object.hasOwn(table, word) ? table[word] : undefined;
}

/** The word after the option `name`. An option without a word after it counts as not given. */
export function optionValue(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1] || undefined;
}
